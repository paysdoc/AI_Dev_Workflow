# AI Dev Workflow (ADW)

ADW is an agentic SDLC framework: it turns issues on GitHub, GitLab, or Jira into reviewed, tested, and documented pull requests by orchestrating Claude Code agents through a configurable plan → build → test → review → document pipeline.

## What it does

- **SDLC orchestrators** — `adwSdlc` runs baseline → install → plan ∥ scenarios → plan/scenario alignment → build → unit tests → scenario fix loop → review → document → PR → proof publish for one issue, handing merge to `adwMerge`; `adwPlanBuild*`, `adwChore`, `adwPatch` and the single-phase scripts (`adwPlan`, `adwBuild`, `adwTest`, `adwPrReview`, `adwDocument`) compose subsets.
- **Issue classification and routing** — an LLM classifies each issue as `/chore`, `/bug`, `/feature` or `/pr_review` and routes it to the matching orchestrator; `adw:*` labels override the classifier.
- **Cron and webhook triggers** — `trigger_cron.ts` polls every 20 s and `trigger_webhook.ts` takes HMAC-signed GitHub webhooks (optional Cloudflare tunnel), each event isolated so one failure cannot crash the trigger.
- **Dependency-aware scheduling** — an LLM extracts `blocked by` dependencies, deferred issues are unblocked when their blocker closes, and a per-repo concurrency cap and region-overlap check limit parallel work.
- **Plan-then-build pipeline** — plans live only in the issue's worktree; the build agent works through them with a novelty progress gate that stops builds that loop or make no progress.
- **BDD scenario validation** — per-issue `@adw-{N}` scenarios are written alongside the plan, one per acceptance criterion observable at a declared Real Boundary and none, with the reason stated, when the issue has no such behaviour; they are aligned with the plan, driven red-to-green by the build agent (which writes the step definitions), then frozen during the scenario fix loop and re-checked against the issue for fidelity; a boundary-tag gate fails any scenario whose `@boundary-<name>` tag is missing or names no Real Boundary declared in `.adw/scenarios.md`.
- **Machine gates before review** — type checks, lint, build, unit tests and `@regression`/per-issue scenarios must pass first; fix loops reject suppression comments and weakened check configuration.
- **Baseline gate** — the base branch is checked and its dev server started first; a red base or a pre-existing regression parks the workflow instead of handing it to the fix agent.
- **Application-type-driven evidence** — `cli`, `web` (ADW-owned Playwright project) or `mobile:kotlincm` (per-workflow Android emulator and iOS simulator) decides how scenarios run and what proof is collected.
- **Passive review with auto-patching** — the reviewer judges scope, scenario fidelity, proof images and coding guidelines; blockers are auto-patched (`patchAgent`/`refactorAgent`) up to a retry cap, then the workflow ends as `review_failed`.
- **Chore fast-path diff gate** — `adwChore` lets Haiku classify the diff as `safe` (auto-merge) or `regression_possible` (full review).
- **HITL-gated auto-merge** — `adwMerge` merges when `(no hitl label) OR (PR approved)`, after merging the base branch in (resolving conflicts) and re-running the scenarios on the result.
- **Operator directives** — `## Retry`, `## Continue` (waive a base-branch park) and `## Cancel` (scorched-earth reset) comments steer parked, failed or stuck workflows.
- **Documentation generation** — `documentAgent` writes feature docs to `app_docs/`; a CI gate and a daily sweep keep the `.adw/conditional_docs.md` index healthy.
- **Scenario lifecycle sweep** — per-issue scenarios are removed 14 days after merge behind a static-check gate, from the per-issue and step-definition directories `.adw/scenarios.md` names; a step-definition file a remaining scenario still uses is kept, and for cucumber-js, cucumber-jvm and playwright-bdd the sweep files one `adw:chore` issue listing the step definitions that no feature file uses; for cucumber-jvm and playwright-bdd, the definitions a sweep's own removal leaves unused are listed by the next sweep.
- **Scenario proof on the PR** — scenario results and their screenshots go into a `scenario_proof.md` for the reviewer, and a JUnit summary with inline images is posted as a PR comment.
- **Scenario promotion by nomination** — the scenario agent may tag one new scenario per issue `@nominated`, and once a week the cron gathers a repository's Nominations of merged issues into one Promotion Proposal, with an analysis and a checkbox per candidate, for the owner to decide by closing it; as soon as it is closed, the webhook (with the cron's daily pass as the safety net) files one `adw:chore` implementation issue for the candidates ticked when it was closed as completed, which merges without a second human gate, and declines the others; promotion into `features/regression/` stays a human decision.
- **Regression Suite audit** — `bunx tsx adws/adwRegressionAudit.tsx [--target-repo owner/repo]` files one `adw:none` audit issue that lists every regression scenario with its execution level, its covering unit test and a keep-or-remove recommendation, the scenarios to keep ticked in advance; closing it as completed makes ADW file one `adw:chore` removal issue right away, from the `issues.closed` webhook (the cron's daily pass is the safety net), which also deletes the step definitions left unused and prunes the vocabulary, and closing it as not planned, or leaving it open, changes nothing.
- **Multi-provider support** — `IssueTracker`/`CodeHost` ports from `@paysdoc/devplatform` back GitHub, GitLab and Jira issue trackers and GitHub/GitLab code hosts, plus GitHub Projects V2 board automation.
- **Resilience primitives** — worktree isolation, per-issue spawn locks, PID liveness and heartbeats, takeover with worktree reuse probing, hung-orchestrator detection, dev-server and device janitors, and remote stage reconciliation.
- **Rate-limit and auth recovery** — in-process waits for known reset times, a per-repo pause queue with automatic resume, and a `paused_auth` queue with Slack alerts.
- **Cost tracking and reporting** — per-phase, per-model token costs with multi-currency output, CLI-cost divergence detection and persistence to a Cloudflare D1 Cost API.
- **Framework self-upgrade** — a hash gate detects a stale `.adw/` in a target repo and regenerates it through an `adwUpgrade` PR, with bounded redrive of failed upgrades.
- **Target-repo bootstrap and guardrails** — `/adw_init` writes `.adw/` config, runs `depaudit` supply-chain setup and propagates secrets; every target-repo agent runs with an injected deny list and hooks and with auto-memory disabled.
- **CI guards** — lint scripts block direct `git`/`gh` shell-outs, hard-coded branch names and model literals; a JSONL conformance check catches Claude CLI stream-format drift.
- **Screenshot hosting** — review and proof screenshots are uploaded to Cloudflare R2 and served through the `screenshot-router` Worker.
- **Operator tooling** — `healthCheck.tsx` validates environment, git and Claude CLI, and `adwClearComments.tsx` resets an issue's comments.

*Built solo over roughly two months as a way to think seriously about how AI-assisted software systems should be designed, governed, and verified. Self-hosting from week one. The decisions and failure modes below are the substance of what I learned.*

---

## About this project

ADW began as an extension of the foundational orchestration patterns from IndyDevDan's [Agentic Engineer course](https://agenticengineer.com/) and grew over roughly 2,900 commits and 460 merged PRs into a production-shaped framework safe to run unattended against real repositories. It has been self-hosting since the first week — the project's own commits are produced by ADW driving its own implementation, with subjects prefixed `plan-orchestrator:`, `build-agent:`, `alignment-agent:`, `review-patch-agent:`, and so on. Running ADW against its own repository from the first week is where most of the design decisions came from — failures hit fast and had to be fixed before the next session.

The most valuable artifact in this repository isn't the framework. It's the trail of failure modes that reshaped it, and the design decisions that came out of those failures. Most of what I learned about agentic systems came from operating one, not from reading about them.

The sections that follow are the load-bearing parts: the design decisions that turned out to matter, the failure patterns that recurred until I rebuilt the underlying primitive, and the boundaries I deliberately chose not to cross. The operator documentation — setup, configuration, usage — sits below the break.

## Key design decisions

These are the load-bearing choices. Each one was validated by an incident or a repeated failure mode rather than by upfront design.

**Worktree-per-issue, not branch-switching.** Every workflow runs in its own `.worktrees/{branch}/` directory. Concurrent issues mean concurrent worktrees. The cost is disk usage and the complexity of `worktreeReset`. The benefit is zero branch-state contamination, trivially safe parallel runs, and a stuck workflow that can be reclaimed by resetting *its* worktree without touching others.

**Single-host constraint, no clustering.** Cron and webhook triggers are explicitly host-local. The orchestrator-coordination PRD makes this a deployment convention, not a code-level guarantee. The rationale is that cross-host distributed locking adds complexity disproportionate to the benefit — one team, one repo, one host suffices. The escape hatch is `## Cancel`, which performs scorched-earth cleanup on the host that processes it first.

**Stateless auto-merge gate.** The rule is `gate_open = (no hitl on issue) OR (PR is approved)`, re-evaluated on every cron tick rather than cached from workflow start. Human gating becomes a real-time decision: add `hitl` before the PR opens to defer merge, remove it later to re-enable. Any cached state was a source of "why didn't it merge?" support load; the stateless rule is trivially auditable.

**BDD scenarios as the plan/implementation contract.** Scenarios are not just tests — they are the validation surface that catches plan-implementation drift. `alignmentAgent` reconciles the plan with the issue's scenarios in a single pass, with the issue body as the arbiter, and records what it cannot reconcile as warnings instead of halting. Per-issue scenarios (run only by their own workflow's test phase, by `@adw-{N}` tag) were split from regression scenarios (the standing suite) because mixing them caused the runner to fail on draft scenarios and produced ambiguous "is this regression?" decisions.

**LLM diff gate for chores.** Chores skip review and document by default but only auto-merge if Haiku classifies the diff as `safe`. `regression_possible` falls through to the full review path; classifier failure defaults to `regression_possible` (fail-safe). Chore volume is high and full review on every CSS tweak is wasteful, but unguarded auto-merge once produced a regression that triggered this design.

**Cost persisted in D1, not in git.** Cost tracking originally lived as CSV files committed by ADW into the target repo's git history. This produced a year's worth of merge and rebase bugs in two months (see failure modes below). The eventual fix was not another patch but a model change: cost records are posted to a Cloudflare D1-backed Worker, decoupling cost from the target repo's git history. CSV and D1 were written side by side during the rollout; the CSV writer has since been removed.

**Polymorphic prompts.** Slash command prompts for `/feature`, `/bug`, `/chore`, `/patch`, and `/pr_review` were unified around conditional sections that adapt to the issue type. Earlier each command had its own prompt and they drifted independently. The cutover folded scenario-writing rules and conditional docs into a single shared structure.

**The coordination kernel as a composed set of primitives.** The single most over-engineered part of the codebase, and it earned its complexity through painful production lessons. The kernel is composed of: a per-issue `spawnGate`, PID + start-time liveness checks (reuse-safe), a heartbeat ticker writing `lastSeenAt` to top-level state, a pure-query `hungOrchestratorDetector`, a destructive-but-targeted `worktreeReset`, `remoteReconcile` to derive stage from remote GitHub artifacts when local state is missing, and a `takeoverHandler` that wires all of the above into a single decision tree. None of these existed at the start. Each one came out of a class of bug that scattered point-fixes failed to resolve.

## Recurring failure modes and what they taught me

Mining the git log for `fix:` commits surfaces seven patterns that recurred across the codebase. Each one drove a substantive design change. The trails are kept because the verification — that these are real bugs with real PRs — matters more than the prose.

### Spawn duplication and split-brain

Cron and webhook triggers raced on the same issue, both passing locks, both spawning orchestrators. The trail runs across April 8th to April 20th: scattered patches to spawn deduplication, pause-queue guard ordering, and cross-trigger locking, none of which fully stuck.

The resolution came on April 20th as a single day of merged PRs that rebuilt the coordination layer from scratch: `processLiveness` (PID-reuse-safe), `heartbeat`, `spawnGate` lifetime extended to the full orchestrator life, `hungOrchestratorDetector`, `takeoverHandler` wiring it all together, `remoteReconcile` for stage derivation, and `worktreeReset` for safe takeover. This is the single largest architectural pivot in the project's history.

**Lesson:** scattered point-fixes are a signal that the underlying primitive is wrong. Rebuild the primitive.

### Worktree discovery and branch lookup

Worktrees were being looked up by issue number rather than branch name, or vice versa, causing stale or missing returns. Bugs landed on Feb 26, Mar 3, Apr 26, and Apr 27 — repeatedly, against the same module.

The fix was extracting `vcs/worktreeQuery.ts` as a typed surface and making branch-name assembly deterministic, so every component (planAgent, prAgent, worktree creator, takeoverHandler) computes the same name from the same inputs (`{type, issueNumber, adwId, slug}`).

**Lesson:** identifier coupling that appears innocuous — issue maps to branch maps to worktree — accumulates lookup ambiguity until it's made deterministic at a single point.

### Cost CSV merge and rebase bugs

ADW committed cost CSVs into the target repo's branch. This caused conflicts every time a workflow ran in parallel or after a rebase. Six bugs landed in three days (Mar 6 through Mar 9): unstaged-changes errors, deletion races, rebase errors, then a rewrite of the commit mechanism, then yet another deletion bug.

The eventual fix was not another patch. It was a data-model change: cost records go to a Cloudflare D1-backed Worker, decoupling cost from target-repo git history.

**Lesson:** when fixes pile up against the same module faster than they stick, the data model is wrong.

### State-file overwrite races

`completeWorkflow` was overwriting an `awaiting_merge` stage that had been set later by a different code path. The fix surface ran across April 3rd to April 20th, ending in a formalized stage taxonomy: `discarded` introduced as a terminal state, separate from `abandoned`, and the top-level state schema extended with `pid`, `pidStartedAt`, and `lastSeenAt` fields.

**Lesson:** implicit state machines drift over time. Making them explicit prevents the next race.

### GitHub Project Board flakiness

Board V2 GraphQL operations failed for auth (the default `gh` token works for most things, but project boards require a PAT), lost column order and option IDs on update, and miscolored status options. The fix landed first as scattered patches across April 16th to April 18th, then as a consolidation: a `withProjectBoardAuth` wrapper covering every board operation site.

**Lesson:** when an external API has a non-obvious auth contract, codify it in a single chokepoint *before* every call site grows its own copy.

### Rate limit and token limit detection

False positives on token limits, missing detection of 529 overloaded errors, output tokens not displayed. The fix was twofold: structured JSONL parsing (`claudeStreamParser.ts`) replaced regex against stdout, and an explicit pause and resume queue (`pauseQueue.ts` with `pauseQueueScanner.ts`) replaced ad-hoc retry. A `five_hour` limit with a known reset time is now ridden out in-process by the phase runner (`rateLimitWaitPolicy.ts`, `phaseRunner.ts`) instead of exiting to that queue; everything else — a `seven_day` limit, an unknown limit type, or any limit with no reported reset time — still goes through it.

**Lesson:** parsing CLI human-readable output is fragile. Commit to the structured stream early.

### Classifier misidentification

The issue classifier was triggering on `clear` comments, on comment deletes, and on the literal substring "adw" appearing inside other words. Five fixes between March 1st and April 9th, culminating in the `## Cancel` directive replacing the bare-word `clear`/`adw` heuristic.

**Lesson:** trigger-by-substring is convenient until the trigger word collides with normal English. An explicit, intentional directive parses reliably.

## Status

ADW is a working open-source agentic SDLC framework demonstrating multi-agent orchestration, governance gating, multi-provider abstraction, cost telemetry, and DDD ubiquitous language as a real system rather than slideware. It is not actively seeking contributors and is not pitched as a product. It exists as substrate for evaluating architectural trade-offs around AI in enterprise SDLCs, and as a way for me to do that thinking concretely rather than in the abstract.

If you want to evaluate the codebase directly, the recommended reading order is:

1. `adws/adwSdlc.tsx` — the canonical full pipeline, around 150 lines, reads top-to-bottom.
2. `adws/triggers/trigger_cron.ts` together with `adws/triggers/takeoverHandler.ts` — the control loop.
3. `adws/phases/orchestratorLock.ts` together with `adws/triggers/spawnGate.ts` — the locking model.
4. `adws/core/processLiveness.ts`, `adws/core/heartbeat.ts`, and `adws/core/hungOrchestratorDetector.ts` — the liveness model.
5. `@paysdoc/devplatform/providers` (`forgeProviders()`) together with `@paysdoc/devplatform`'s port types — the provider abstraction, now supplied by the library rather than in-tree; `adws/core/launchGitContext.ts` calls `forgeProviders()` to assemble the same provider triple at the launch boundary, bound to the same identity as the GitContext.
6. [UBIQUITOUS_LANGUAGE.md](UBIQUITOUS_LANGUAGE.md) — domain terms (Workflow, Phase, Stage, Orchestrator, Worktree, Spawn Lock, Takeover, etc.). Worth reading before any unfamiliar phase.
7. [docs/prd/orchestrator-coordination-resilience.md](docs/prd/orchestrator-coordination-resilience.md) — the design rationale for the coordination kernel.
8. [docs/adr/README.md](docs/adr/README.md) — one record per design decision, including the ones that were replaced, each with its sources.

---

## Operator documentation

Everything below is for someone who wants to run ADW against a target repository. The framing above is for someone evaluating the codebase or its author.

## Acknowledgments

ADW would not exist without the work of these contributors:

- **[IndyDevDan](https://github.com/disler)** — his [Agentic Engineer course](https://agenticengineer.com/) provided the foundational codebase that ADW grew out of. The original orchestration patterns and agent composition came from there.
- **[Matt Pocock](https://github.com/mattpocock)** — his [skills repository](https://github.com/mattpocock/skills) contributed several of the Claude skills used throughout ADW.

Thank you both.

## Setup

### 1. Install Prerequisites

**Required:**

| Tool | Purpose | Install (macOS) | Install (Linux) |
|------|---------|-----------------|-----------------|
| [Node.js](https://nodejs.org/) (>= 18) | Runtime for ADW scripts (launched as `bunx tsx`) and for the Claude Code CLI | `brew install node` | `sudo apt install nodejs` |
| [Git](https://git-scm.com/) | Version control, worktrees, branching | `brew install git` | `sudo apt install git` |
| [Bun](https://bun.sh/) | Package manager and script launcher | `brew install oven-sh/bun/bun` | `curl -fsSL https://bun.sh/install \| bash` |
| [GitHub CLI](https://cli.github.com/) | Issue/PR operations, GraphQL, auth | `brew install gh` | `sudo apt install gh` |
| [Claude Code CLI](https://docs.anthropic.com/en/docs/claude-code) | AI agent execution | `npm install -g @anthropic-ai/claude-code` | `npm install -g @anthropic-ai/claude-code` |

**Optional:**

| Tool | Purpose | Install (macOS) | Install (Linux) |
|------|---------|-----------------|-----------------|
| [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/) | Cloudflare tunnel for webhook server | `brew install cloudflared` | See Cloudflare docs |
| [Docker](https://www.docker.com/) | BDD test isolation in containers | `brew install --cask docker` | `sudo apt install docker.io` |
| [depaudit](https://github.com/paysdoc/depaudit) | Supply-chain audit tooling; auto-installed into target repos by `adw_init` | `npm install -g depaudit` | `npm install -g depaudit` |

**System utilities** (pre-installed on macOS and most Linux distributions):
- `lsof` — used by the dev server janitor and worktree cleanup to find processes holding file handles
- `which` — used for health checks and CLI binary resolution

```bash
# Authenticate GitHub
gh auth login
```

### 2. Install Dependencies

```bash
bun install
```

### 3. Configure Environment

Copy the root-level `.env.sample` to `.env` and fill in the required values:

```bash
cp .env.sample .env
# Then edit .env with your actual credentials and configuration
```

ADW runs on your Claude subscription by default; no Anthropic API key is needed.

Required and optional environment variables (see `.env.sample` for full reference):
- `GITHUB_REPO_URL` - Your GitHub repository URL
- `ANTHROPIC_API_KEY` - (Optional) Anthropic API key. Leave it unset to run on your Claude subscription (log in once with `claude auth login`); setting it moves billing for every agent ADW starts from the subscription to the Anthropic API.
- `CLAUDE_CODE_PATH` - (Optional) Path to Claude CLI, defaults to `claude`
- `GITHUB_PAT` - (Optional) GitHub personal access token, only needed if using a different account than `gh auth login`. Use a classic PAT with the `project` scope for Projects V2 board automation — fine-grained `github_pat_...` tokens are unreliable against Projects V2 GraphQL on user-owned boards. **Migration note:** the legacy `GITHUB_PERSONAL_ACCESS_TOKEN` alias is no longer read; operators must set `GITHUB_PAT`.
- `GITHUB_APP_ID` - (Optional) GitHub App ID for app-based authentication (comments appear as the app)
- `GITHUB_APP_SLUG` - (Optional) GitHub App slug, used with `GITHUB_APP_ID`
- `GITHUB_APP_PRIVATE_KEY_PATH` - (Optional) Path to GitHub App private key PEM file
- `GITHUB_WEBHOOK_SECRET` - (Optional) Required only for webhook trigger
- `TARGET_REPOS_DIR` - (Optional) Directory for storing cloned target repository workspaces, defaults to `~/.adw/repos`
- `MAX_CONCURRENT_PER_REPO` - (Optional) Maximum concurrent in-progress issues per repository, defaults to `5`
- `MAX_FAILURES` - (Optional) Max upgrade-lane regeneration failures before escalating to a human, defaults to `3`
- `RUNNING_TOKENS` - (Optional) Show running token totals in issue comments, defaults to `false`
- `SHOW_COST_IN_COMMENTS` - (Optional) Show cost breakdowns in GitHub issue/PR comments, defaults to `false`
- `JIRA_BASE_URL` - (Optional) Jira instance URL, required only when using Jira as the issue tracker
- `JIRA_PROJECT_KEY` - (Optional) Default Jira project key
- `JIRA_EMAIL` - (Optional) Jira Cloud auth email; read by `adws/core/forgeWiring.ts`'s wiring, never by the adapter (#818; relocated from `repoContext.ts` in #823)
- `JIRA_API_TOKEN` - (Optional) Jira Cloud API token; read by `adws/core/forgeWiring.ts`'s wiring, never by the adapter (#818; relocated from `repoContext.ts` in #823)
- `JIRA_PAT` - (Optional) Jira Data Center/Server personal access token (use instead of email + API token); read by `adws/core/forgeWiring.ts`'s wiring, never by the adapter (#818; relocated from `repoContext.ts` in #823)
- `GITLAB_TOKEN` - (Optional) GitLab personal access token (needs api scope), required only when using GitLab; read by `adws/core/forgeWiring.ts`'s wiring, never by the adapter (#818; relocated from `repoContext.ts` in #823)
- `GITLAB_INSTANCE_URL` - (Optional) GitLab instance URL, defaults to `https://gitlab.com`; read by `adws/core/forgeWiring.ts`'s wiring, never by the adapter (#818; relocated from `repoContext.ts` in #823)
- `CLOUDFLARE_ACCOUNT_ID` - (Optional) Cloudflare account ID, required only for screenshot upload functionality
- `R2_ACCESS_KEY_ID` - (Optional) R2 access key ID, required only for screenshot upload functionality
- `R2_SECRET_ACCESS_KEY` - (Optional) R2 secret access key, required only for screenshot upload functionality
- `COST_API_URL` - (Optional) Cost API Worker URL for D1 cost database writes (e.g., `https://costs.paysdoc.nl`)
- `COST_API_TOKEN` - (Optional) Bearer token for Cost API authentication
- `SLACK_WEBHOOK_URL` - (Optional) Slack Incoming Webhook URL for error/problem reporting. Propagated by `adw_init` to each target repo's GitHub Actions secrets via `gh secret set`. Missing values are logged as warnings and do not fail init.
- `SOCKET_API_TOKEN` - (Optional) Socket.dev API token for supply-chain scanning (required only for depaudit). Propagated by `adw_init` to each target repo's GitHub Actions secrets via `gh secret set`. Missing values are logged as warnings and do not fail init.

### 4. Bootstrap a target repo with `/adw_init`

`adw_init` initializes a target repository with `.adw/` configuration and supply-chain tooling.

**Automatic regeneration:** once a target repo is bootstrapped, the hash-driven `adwUpgrade.tsx` trigger automatically regenerates `.adw/` whenever the ADW framework hash drifts — no manual intervention needed.

**Manual escape hatch:** to bootstrap or force-reinitialise a target repo, invoke the `/adw_init` slash command inside a Claude Code CLI session opened against that repo:

```
/adw_init
```

During init, `adw_init` runs `depaudit setup` in the target repo worktree (requires `npm install -g depaudit` on the ADW host) and propagates `SOCKET_API_TOKEN` and `SLACK_WEBHOOK_URL` to the target repo's GitHub Actions secrets via `gh secret set`. If either env var is missing, a warning is logged and `adw_init` continues.

`adw_init` detects the application type (`cli` or `web`) and writes `## Application Type` to `.adw/project.md`. `mobile:kotlincm` is set by hand only: `adw_init` never detects it, and preserves it. When it cannot decide, it leaves the section out, and ADW parks the repository's issues until the section is added by hand or `adw_init` is re-run. A value set by hand survives regeneration.

`adw_init` also writes the repository's Real Boundaries under `## Real Boundaries` in `.adw/scenarios.md`, from the application type: a `cli` repository gets `cli`, `http` or `package` for each of a command-line tool, an HTTP service and a library that it is; a `web` repository gets `browser`, and `http` too when it serves an HTTP API besides its pages; a `mobile:kotlincm` repository gets `app`. A list the repository already has is kept as it is, so that an upgrade never resets it, and when the type is undecided the section is left out for the scenario agent to create. `adw_init` copies `templates/vocabulary.md.template` to `features/regression/vocabulary.md` only when the repository has no registry yet; the template describes execution at a Real Boundary, lists no in-process execution pattern and states that the vocabulary binds the Regression Suite only.

When the type is `mobile:kotlincm`, `adw_init` then writes the descriptors the repository's own `:scenarios` Gradle module needs, even before the repository has a manifest: a Gradle unit-test command (every module's `test` task except `:scenarios:test`, its JUnit reports gathered into `$ADW_UNIT_TEST_REPORT_PATH`) and a Gradle build command (`./gradlew build -x test`, which passes with a note while the repository has no Gradle build yet, so that the bootstrap issue's baseline is green), `N/A` for the dev server, `cucumber-jvm` with Kotlin step definitions under `scenarios/src/test/kotlin`, run-by-tag and regression commands for `:scenarios` with a cucumber tag filter, the four device-source sections of `.adw/project.md` (`## Android System Image`, `## Android Device Profile`, `## iOS Device Type`, `## iOS Runtime`: defaults when absent, kept when set) and a `## Scenario Run Contract` in `.adw/scenarios.md` (the device variables, the `cucumber.*` system properties the `:scenarios` test task passes on to cucumber-jvm, among them the dry-run properties of the Per-Issue Sweep, the JUnit attachment lines and the `android/` and `ios/` screenshot directories). For this type a `## Run Tests` that holds only `N/A` is replaced; any other existing command is kept.

For a `web` repository, `adw_init` also installs ADW's Playwright project in `features/`, even when the application is not a Node application: `features/playwright.config.ts` from `templates/playwright/`, `features/package.json` (created only when absent), `features/.gitignore` (which keeps `node_modules/` and the generated tests out of git), `npm install` and the browser install. The configuration is byte-identical in every `web` repository and reads the repository's values only from `ADW_APPLICATION_URL`, `ADW_PROOF_DIR` and `ADW_JUNIT_REPORT_PATH`; every upgrade overwrites it, and the upgrade installs the project itself after the `/adw_init` agent, so the regen commit carries `features/package-lock.json`. An existing e2e setup elsewhere in the repository (its own Playwright, Cypress or Cucumber configuration, tests and dependencies) is left as it is, and ADW does not use it. ADW no longer reads `.adw/review_proof.md`, so a repository that still has one can delete it.

### 5. Run ADW

```bash
# Process a single issue (plan + build)
bunx tsx adws/adwPlanBuild.tsx 123

# Full pipeline with testing
bunx tsx adws/adwPlanBuildTest.tsx 123

# Complete SDLC (plan + build + test + review + document)
bunx tsx adws/adwSdlc.tsx 123
```

See [adws/README.md](adws/README.md) for full usage documentation.

## Single-host constraint

For a given repository, only one host may run `trigger_cron.ts` and `trigger_webhook.ts` at a time. This is a deployment convention, not enforced by code.

**Why it matters:** the per-issue spawn lock ([`adws/triggers/spawnGate.ts`](adws/triggers/spawnGate.ts)), the PID+start-time liveness check, the heartbeat ticker, and the worktree-reset recovery path are all host-local. They cannot detect or coordinate with an orchestrator running on a different machine.

**This is undefined territory, not degraded performance.** Running two hosts against one repo can produce:
- Split-brain spawns: two orchestrators claiming the same issue simultaneously
- Two pull requests targeting the same issue branch
- Clobbered worktrees when one host resets what the other is writing
- Misclassified liveness: hung-detector logic reading remote-host PIDs as dead

The design makes no attempt to predict or recover from these outcomes.

**Safe alternative:** for development or testing, point the dev host at a fork or a dedicated test repo. Never share a production repo between a laptop cron and a production server cron.

**Escape hatch:** if you suspect split-brain (duplicate spawns, stranded worktrees, conflicting branches), post `## Cancel` on the affected issue. The next cron cycle or webhook event that picks it up will run the scorched-earth cleanup: kill agent processes, remove worktrees, delete state directories, and clear GitHub comments. The issue re-enters the queue on the following cycle.

See [adws/README.md](adws/README.md#single-host-constraint) for the full operator guidance and split-brain failure mode.

## Auto-merge gate

Every `awaiting_merge` issue is re-evaluated on each cron tick using a single stateless rule:

```
gate_open = (no hitl on issue) OR (PR is approved)
```

The four canonical rules:

1. **No `hitl` label on the issue** → `gate_open = true` → auto-merge fires (any issue type — chore, bug, feature).
2. **`hitl` on issue, PR not approved** → `gate_open = false` → defer (no state write, no comment; cron re-checks next tick).
3. **`hitl` on issue, PR approved** → `gate_open = true` → auto-merge fires (order of events irrelevant).
4. **`hitl` removed (with or without approval)** → falls back to rule 1 → auto-merge becomes eligible again on the next cron tick.

**Disciplined pre-add workflow:** if you want a merge to be human-gated, add the `hitl` label to the issue **before** the orchestrator opens the PR. The gate is checked in real time — not cached from workflow start.

**`## Cancel` interaction:** after cancel + re-run, the new run's gate evaluates the **current** label state — the gate is stateless, so removing `hitl` between cycles is sufficient to re-enable auto-merge. A human who wants to truly stop a merge mid-race must post `## Cancel` to stop the workflow entirely.

**Chore pipeline:** the chore pipeline now uses the same gate as bug/feature pipelines. `adwChore.tsx` writes `awaiting_merge` after PR creation and delegates merging to `adwMerge.tsx` via the cron — there is one merge path and one gate.

## Domain Language

ADW uses a DDD-style ubiquitous language to keep code, documentation, and conversation aligned. See [UBIQUITOUS_LANGUAGE.md](UBIQUITOUS_LANGUAGE.md) for canonical term definitions, aliases to avoid, and a worked example dialogue.

## Testing

ADW uses BDD scenarios for validation (see `.adw/scenarios.md`).

### BDD scenario layout

| Directory | Purpose |
|---|---|
| `features/regression/` | Promoted regression suite — run by the `@regression` tag. |
| `features/per-issue/` | Per-issue scenarios — run only by their own workflow's test phase (by `@adw-{N}` tag), never as part of the regression run; retained for 14 days after the issue's PR merges and then swept by the cron probe, which reads the per-issue and step-definition directories `.adw/scenarios.md` names, keeps a step-definition file a remaining scenario still uses, and for cucumber-js, cucumber-jvm and playwright-bdd files one `adw:chore` issue listing the step definitions that no feature file uses; for cucumber-jvm and playwright-bdd, the definitions a sweep's own removal leaves unused are listed by the next sweep. File naming: `feature-{issueNumber}.feature`. |

Top-level `features/*.feature` files were removed in the BDD cutover (issue #493). All promoted scenarios now live exclusively under `features/regression/`.

### `.adw/scenarios.md` optional sections

Three optional sections activate the regression-suite contract. When absent, the `scenario_writer` prompt uses its legacy free-form behaviour.

| Section | Effect when present |
|---|---|
| `## Per-Issue Scenario Directory` | `scenario_writer` routes per-issue output to `<value>/feature-{N}.feature` instead of the fallback directory. |
| `## Regression Scenario Directory` | Names the regression suite's directory. `scenario_writer` never writes into it and reads its scenarios before it nominates one of its own; the suite grows only by a Promotion that a human decides (ADR-0068). |
| `## Vocabulary Registry` | Names the phrase registry of the regression suite. Per-issue scenarios are phrased freely (ADR-0067). |

### Scenario Promotion

Promoting a per-issue scenario into `features/regression/` is a deliberate human decision. The scoring promotion sweep, with its threshold ramp, its `@promotion-suggested-<date>` tag and its rot/reuse advisory comment on promotion PRs, was removed under [ADR-0068](docs/adr/0068-promotion-by-nomination-and-human-decided-proposal.md). A per-issue scenario that still carries an old suggestion tag is swept on the normal 14-day rule. The scenario agent may nominate at most one scenario it creates per issue with the `@nominated` tag (`@nomination-declined` marks one the owner declined, never nominated again), and `adws/promotion/nominationCollector.ts` collects the Nominations of merged issues from the default branch. The cron checks once a day (`PROMOTION_PROPOSAL_INTERVAL_CYCLES`) whether a repository's Promotion Proposal is due (`adws/triggers/promotionProposalPass.ts`). At most once every `PROMOTION_PROPOSAL_INTERVAL_DAYS` (default 7), counted from the newest proposal on the forge, and only while no proposal is open, it files one Promotion Proposal for the Nominations of merged issues that no earlier proposal listed. Each candidate gets a checkbox and the analysis `/promote_regression_vocabulary` writes for it: why it qualifies, how it fits the Regression Suite, and its overlap with the scenarios already there. The proposal is labelled `adw:none`, so the pipeline never works it, and `promotion-proposal`. When the owner closes a proposal, the `issues.closed` webhook starts the decision pass for that repository at once (`adws/triggers/issueClosedDecisionRouter.ts`); once a day (`PROMOTION_DECISION_INTERVAL_CYCLES`), right after the Per-Issue Sweep, and also in the cron's first tick after every start, the cron runs it again as the safety net for a missed delivery. The decision pass (`adws/triggers/promotionDecisionPass.ts`, deciding through the pure `adws/promotion/promotionDecider.ts`) acts on each proposal the owner has decided. Closing a proposal as completed approves the candidates ticked at that moment: ADW files one implementation issue labelled `adw:chore` and `regression-promotion`, never `hitl`, that links the proposal and names the approved scenarios. The chore pipeline works it without a scenario-writing phase: it moves each scenario on its own into the Regression Suite, reworded to the Vocabulary Registry, with the step definitions it needs, runs its test and review phases, and pre-approves the pull request, which merges without a second human gate. Every candidate not approved is declined: closing a proposal as not planned, or as completed with nothing ticked, declines them all, and so does leaving it open for 30 days, after which ADW closes it with a comment. A declined scenario's `@nominated` becomes `@nomination-declined` through an immediately merged pull request from `chore/nomination-decline`, so no later proposal offers it and the Per-Issue Sweep removes it on its 14-day rule. ADW leaves one comment with a hidden decision marker on each proposal it acts on, so it acts on each proposal once, also across cron restarts. The Per-Issue Sweep keeps the per-issue files of the candidates of every proposal not yet decided, open or closed, and of the scenarios every open implementation issue promotes, so their step definitions count as used and the unused step definition chore does not list them.

### Regression Suite audit

The Regression Suite audit applies the layer rule of [ADR-0067](docs/adr/0067-scenarios-prove-only-behaviour-at-a-declared-real-boundary.md) to a suite built before it, once per repository, through the proposal mechanism of [ADR-0068](docs/adr/0068-promotion-by-nomination-and-human-decided-proposal.md). The owner starts it by hand:

```sh
bunx tsx adws/adwRegressionAudit.tsx                                              # ADW's own repository
bunx tsx adws/adwRegressionAudit.tsx --target-repo owner/repo [--clone-url <url>]  # a target repository
```

The command exits 0 only when it filed the audit with every page. It refuses, with exit 1, while an audit of the repository is still open (close that one as not planned to run the command again), and when the forge cannot list the audits, no checkout of the default branch can be made, the Regression Suite holds no scenario or the Gherkin parser rejects one of its feature files. It audits every scenario of every `.feature` file under the `## Regression Scenario Directory` that `.adw/scenarios.md` names (default `features/regression`), read from a checkout of the default branch on `chore/regression-audit` that it never commits to; a `@regression` scenario outside that directory is not audited. The audit agent (`/audit_regression_suite`, `adws/agents/regressionAuditAgent.ts`) judges the scenarios in batches of 15 (`MAX_AUDIT_BATCH_SCENARIOS`) and writes nothing. For each scenario it traces the step definitions into the support code and names the Real Boundary the step code drives, or says that it runs in-process, whatever its `@boundary-<name>` tag claims. It names the unit test that asserts the same behaviour, if any, and recommends `keep` or `remove` with a reason: remove when the scenario runs in-process and a unit test covers it, when a scenario that drives a Real Boundary already guards the same behaviour, or when its step definitions rot; keep an in-process scenario that no unit test covers, saying that a unit test would replace it.

ADW files the result as one issue labelled `adw:none` and `regression-audit`, with one checkbox per scenario. A tick means keep, and the scenarios recommended to keep are ticked in advance. Each scenario shows its execution level (a Real Boundary's name or In-process), its covering unit test ("None found." when there is none) and the recommendation with its reason. A suite too large for one issue description continues on numbered page comments that ADW posts on the same issue, and the boxes of every page count. To decide, tick what to keep, untick what to remove, and close the issue as completed.

When the owner closes an audit, the `issues.closed` webhook starts the Regression Suite audit decision pass for that repository at once; once a day (`PROMOTION_DECISION_INTERVAL_CYCLES`), and also in the cron's first tick after every start, right after the Promotion Proposal decision pass, the cron runs it again as the safety net. A lock per repository and per pass (`adws/triggers/decisionPassLock.ts`, under `agents/decision_pass_locks/`) lets only one run act at a time across the webhook and cron processes, so the two never both file. The audit decision pass (`adws/triggers/regressionAuditDecisionPass.ts`, ruling through the audit rules of `adws/promotion/promotionDecider.ts`) acts on each audit the owner closed. Closed as completed with at least one scenario unticked, the audit gets one chore issue labelled `adw:chore` and `regression-audit-removal`, never `hitl`, which links the audit and lists the unticked scenarios by feature file. A later pass finds that issue again by its `Removes: Regression Suite audit #N` line instead of filing a second one. The chore pipeline deletes the listed scenarios (and a feature file left empty), deletes the step definitions no remaining feature file uses with the helpers only they used, and prunes the Vocabulary Registry to the phrases a remaining Regression Suite scenario still uses; it runs its test and review phases, and its pull request merges without a second human gate. Closed as completed with nothing unticked, the audit keeps every scenario and nothing is filed. Closed as not planned, it changes nothing, and left open it changes nothing for any length of time: an audit never expires, and ADW never closes one. ADW leaves one comment with a hidden decision marker on each audit it acts on, so it acts on each audit once, also across cron restarts.

### Running BDD scenarios on the host

```bash
# Run all @regression scenarios
NODE_OPTIONS="--import tsx" bunx cucumber-js --tags "@regression"

# Run a specific tag
NODE_OPTIONS="--import tsx" bunx cucumber-js --tags "@mock-infrastructure"

# Run the subprocess surface rows: real ADW processes behind the hermetic subprocess harness
NODE_OPTIONS="--import tsx" bunx cucumber-js --tags "@surface and @subprocess"
```

### Docker (optional)

A generic Docker image (`test/Dockerfile`) provides an isolated runtime (Bun + Git) so
the full `@regression` suite can run inside a container without host-specific dependencies.
The image is generic — no ADW source code is baked in. The repo is mounted read-only at
`/workspace` and is never written. The container copies it with `cp -R` into
`/tmp/bdd/workspace`, then installs dependencies and runs the suite there, because ADW writes
its runtime state (`agents/`, `logs/`) under the working directory. An anonymous volume over
`/workspace/node_modules` keeps the host's `node_modules` out of the copy.
`TEST_RUNTIME=docker` is set automatically inside the container.

Every container run leaves out the scenarios tagged `@host-only`, whatever `--tags` it is given:
they install ADW's Playwright project from the npm registry with the real `npm` and `npx` and drive
a real Chromium, which the image (Bun and Git only) cannot, so they run on the host only.

```bash
# Build the image once (again after any change to test/Dockerfile)
bun run test:docker:build

# Run @regression scenarios inside the container (same results as host, less the @host-only scenarios)
bun run test:docker

# Run a specific tag inside the container
bash test/docker-run.sh --tags "@mock-infrastructure"

# Open an interactive shell for debugging (in the read-only /workspace; no copy is made)
bash test/docker-run.sh --shell
```

The daily `Regression Scenarios` workflow (`.github/workflows/regression.yml`) runs the suite in
two jobs, `host` and `docker`. A manual dispatch runs the job its `runtime` input names. Each
job fails when a scenario fails, is pending or is undefined.

Docker execution is entirely optional — the test suite runs identically on the host without it.
