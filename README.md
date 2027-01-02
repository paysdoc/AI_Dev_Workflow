# AI Dev Workflow (ADW)

ADW is an agentic SDLC framework: it turns issues on GitHub, GitLab, or Jira into reviewed and tested pull requests by orchestrating Claude Code agents through a configurable plan → build → test → review pipeline.

## What it does

- **Pipeline per issue.** An LLM classifies the issue (`/chore`, `/bug`, `/feature`, `/pr_review`; `adw:*` labels override it) and routes it to an orchestrator, unless it answers Opt-Out, for an issue that says ADW must not work it or is evidently a PRD: then nothing is started. The full one, `adwSdlc`, runs baseline → install → plan ∥ scenarios → alignment → build → unit tests → scenario fix loop → review → PR, and hands the merge to `adwMerge`.
- **Triggers.** A cron poller and an HMAC-signed webhook server pick issues up, honour `blocked by` dependencies and cap concurrent work per repository.
- **Isolation and recovery.** Every issue runs in its own git worktree under a per-issue spawn lock, with PID liveness, heartbeats and takeover of dead or hung orchestrators.
- **BDD scenarios as the contract.** Per-issue Gherkin scenarios are written next to the plan, driven red-to-green by the build agent, and checked against the issue before review. A standing Regression Suite grows only by a human decision.
- **Machine gates before review.** Type check, lint, build, unit tests and scenarios must be green before the reviewer is called; the reviewer judges scope, scenario fidelity, proof images and coding guidelines, and its blockers are patched automatically up to a retry cap.
- **Gated auto-merge.** A PR merges when the issue has no `hitl` label or the PR is approved. Chores take a fast path behind an LLM diff gate.
- **Application types.** `cli`, `web` (ADW-owned Playwright project) or `mobile:kotlincm` (Android emulator and iOS simulator per workflow) decides how scenarios run and what proof is collected.
- **Operator directives.** `## Retry`, `## Continue` and `## Cancel` comments steer parked, failed or stuck workflows.
- **Rate-limit and auth recovery.** Known reset times are waited out in-process; everything else goes through a pause queue that resumes by itself.
- **Cost tracking.** Token cost per phase and model, persisted to a Cloudflare D1 Cost API.
- **Target repositories.** `/adw_init` writes a repository's `.adw/` configuration; a hash gate regenerates it when the framework changes. Agents in target repositories run under an injected deny list and hooks.

## About this project

ADW began as an extension of the orchestration patterns from IndyDevDan's [Agentic Engineer course](https://agenticengineer.com/) and has been built solo since February 2026 into a framework safe to run unattended against real repositories. It has been self-hosting since the first week: the project's own commits are produced by ADW (`build-agent:`, `review-patch-agent:` and so on), which is where most of the design decisions came from. Failures hit fast and had to be fixed before the next session.

It is a working system, not a product, and is not seeking contributors. It exists as substrate for evaluating architectural trade-offs around AI in enterprise SDLCs.

Thanks to [IndyDevDan](https://github.com/disler), whose course provided the codebase ADW grew out of, and to [Matt Pocock](https://github.com/mattpocock), whose [skills repository](https://github.com/mattpocock/skills) contributed several of the Claude skills ADW uses.

## Design decisions

Every design decision has a record in [docs/adr/](docs/adr/README.md), including the ones that were replaced. The load-bearing ones:

- [One git worktree per issue](docs/adr/0002-worktree-per-issue.md), not branch switching.
- [A coordination kernel](docs/adr/0034-coordination-kernel.md): lifetime lock, OS liveness, heartbeat and takeover.
- [One host per repository](docs/adr/0035-single-host-per-repo.md), by convention; no clustering.
- [A stateless merge gate](docs/adr/0038-stateless-merge-gate.md): no `hitl` label, or an approved PR.
- [An LLM diff gate for chores](docs/adr/0027-llm-diff-gate-for-chores.md).
- [Cost persisted in D1](docs/adr/0026-cost-computed-locally-persisted-in-d1.md), not in git.
- [Scenarios prove behaviour at a declared Real Boundary](docs/adr/0067-scenarios-prove-only-behaviour-at-a-declared-real-boundary.md).

## Recurring failure modes and what they taught me

Seven patterns recurred in the `fix:` commits of the first two months. Each one drove a design change.

**Spawn duplication and split-brain.** Cron and webhook raced on the same issue, both passing locks, both spawning orchestrators. Twelve days of scattered patches did not stick; the coordination layer was then rebuilt in one day (`processLiveness`, `heartbeat`, `spawnGate`, `hungOrchestratorDetector`, `takeoverHandler`, `remoteReconcile`, `worktreeReset`). *Scattered point-fixes are a signal that the underlying primitive is wrong. Rebuild the primitive.*

**Worktree discovery and branch lookup.** Worktrees were looked up by issue number in one place and by branch name in another, returning stale or missing results. The fix was one typed query surface (`vcs/worktreeQuery.ts`) and deterministic branch names. *Identifier coupling that looks innocuous accumulates lookup ambiguity until it is made deterministic at a single point.*

**Cost CSV merge and rebase bugs.** ADW committed cost CSVs into the target repository's branch, which conflicted on every parallel run and rebase: six bugs in three days. The fix was a data-model change, cost records in D1. *When fixes pile up against one module faster than they stick, the data model is wrong.*

**State-file overwrite races.** `completeWorkflow` overwrote an `awaiting_merge` stage another code path had set. It ended in an explicit stage taxonomy (`discarded` apart from `abandoned`) and `pid`, `pidStartedAt` and `lastSeenAt` in top-level state. *Implicit state machines drift. Make them explicit.*

**GitHub Project Board flakiness.** Board operations failed on auth (project boards need a PAT), lost column order and miscoloured options. The fix was one `withProjectBoardAuth` wrapper around every board call. *When an external API has a non-obvious auth contract, codify it in one chokepoint before every call site grows its own copy.*

**Rate-limit and token-limit detection.** False positives on token limits and missed 529 errors. Structured JSONL parsing replaced regex on stdout, and an explicit pause queue replaced ad-hoc retry. *Parsing a CLI's human-readable output is fragile. Commit to the structured stream early.*

**Classifier misidentification.** The trigger fired on `clear` comments, on comment deletes and on "adw" inside other words. The `## Cancel` directive replaced the bare-word heuristic. *Trigger-by-substring is convenient until the trigger word collides with normal English.*

## Reading the code

1. `adws/adwSdlc.tsx`: the full pipeline, top to bottom.
2. `adws/triggers/trigger_cron.ts` with `adws/triggers/takeoverHandler.ts`: the control loop.
3. `adws/phases/orchestratorLock.ts` with `adws/triggers/spawnGate.ts`: the locking model.
4. `adws/core/processLiveness.ts`, `adws/core/heartbeat.ts` and `adws/core/hungOrchestratorDetector.ts`: the liveness model.
5. `adws/core/launchGitContext.ts`: where the `GitContext` and the `IssueTracker`/`CodeHost` providers of `@paysdoc/devplatform` are assembled.
6. [UBIQUITOUS_LANGUAGE.md](UBIQUITOUS_LANGUAGE.md): the domain terms (Workflow, Phase, Stage, Orchestrator, Spawn Lock, Takeover and so on). Worth reading before any unfamiliar phase.

## Setup

### 1. Prerequisites

| Tool | Purpose |
|------|---------|
| [Node.js](https://nodejs.org/) >= 18 | Runtime for the ADW scripts (launched as `bunx tsx`) and the Claude Code CLI |
| [Bun](https://bun.sh/) | Package manager and script launcher |
| [Git](https://git-scm.com/) | Worktrees and branches |
| [GitHub CLI](https://cli.github.com/) | Issue and PR operations; run `gh auth login` once |
| [Claude Code CLI](https://docs.anthropic.com/en/docs/claude-code) | Agent execution; run `claude auth login` once |
| [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/) (optional) | Tunnel for the webhook server |
| [Docker](https://www.docker.com/) (optional) | Running the Regression Suite in a container |
| [depaudit](https://github.com/paysdoc/depaudit) (optional) | Supply-chain audit that `/adw_init` sets up in target repositories |

### 2. Install and configure

```bash
bun install
cp .env.sample .env
```

`.env.sample` documents every variable. Only `GITHUB_REPO_URL` is required. ADW runs on your Claude subscription by default; setting `ANTHROPIC_API_KEY` moves billing for every agent to the Anthropic API.

### 3. Bootstrap a target repository

Run `/adw_init` in a Claude Code session opened in the target repository. It writes the `.adw/` configuration that ADW reads; see [adws/README.md](adws/README.md#target-repository-configuration-adw).

### 4. Run

```bash
bunx tsx adws/adwSdlc.tsx 123              # one issue through the full pipeline
bunx tsx adws/triggers/trigger_cron.ts     # pick issues up automatically
```

[adws/README.md](adws/README.md) is the operator guide: orchestrators, triggers, directives, the merge gate, the single-host constraint and scenario configuration.

## Testing ADW itself

```bash
bun run lint
bun run test         # type check
bun run test:unit    # Vitest
NODE_OPTIONS="--import tsx" bunx cucumber-js --tags "@regression"
```

`features/regression/` holds the Regression Suite; `features/per-issue/` holds the scenarios of issues in flight, which only their own workflow runs.

To run the Regression Suite in a container instead (Bun and Git only, the repository mounted read-only):

```bash
bun run test:docker:build    # once, and after any change to test/Dockerfile
bun run test:docker
```

A container run leaves out the `@host-only` scenarios, which need a real `npm` and Chromium. The daily `Regression Scenarios` GitHub workflow runs both variants.
