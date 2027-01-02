# ADW operator guide

How to run ADW against a repository. Installation and environment are in the [root README](../README.md#setup); the reasons behind the behaviour described here are in [docs/adr/](../docs/adr/README.md).

## Concepts

- **ADW ID**: each workflow run gets an 8-character ID (e.g. `a1b2c3d4`). It appears in issue comments, commits and PRs, and names the run's state directory `agents/{adwId}/` and its log directory `logs/{adwId}/`.
- **State**: `agents/{adwId}/adw_state.json` carries the run's data between phases and lets a run be resumed under the same ID.
- **Worktree**: each issue is worked in its own git worktree under `.worktrees/`, on a branch named `{prefix}-issue-{issueNumber}-{slug}` (e.g. `feature-issue-456-add-user-authentication`).

The full vocabulary is in [UBIQUITOUS_LANGUAGE.md](../UBIQUITOUS_LANGUAGE.md).

## Orchestrators

All are run as `bunx tsx adws/<script> <issueNumber> [adw-id]` unless noted.

| Script | Phases |
|---|---|
| `adwSdlc.tsx` | Baseline gate, install, plan ∥ scenarios, alignment, build, unit tests with the static checks, scenario fix loop, review, PR, proof publish. Ends at `awaiting_merge`. |
| `adwPlanBuildTestReview.tsx` | Plan ∥ scenarios, alignment, build, tests, review. |
| `adwPlanBuildReview.tsx` | Plan ∥ scenarios, alignment, build, unit tests with the static checks, scenario fix loop, review, PR. |
| `adwPlanBuildTest.tsx` | Plan, build, unit tests with the static checks, scenario fix loop, PR, proof publish. Writes no scenarios; runs `@regression` and any the issue already has. |
| `adwPlanBuild.tsx` | Baseline gate, install, plan, build, unit tests, PR. No scenarios, no alignment. |
| `adwChore.tsx` | Install, plan, build, unit tests, PR, then the diff gate: Haiku rules the diff `safe` (approve and merge) or `regression_possible` (review first). A failed verdict counts as `regression_possible`. No scenarios. |
| `adwPatch.tsx` | A patch plan from `/patch`, build, commit, PR. No full planning phase. |
| `adwPlan.tsx`, `adwBuild.tsx`, `adwTest.tsx`, `adwPrReview.tsx` | One phase each. `adwBuild.tsx` and `adwPrReview.tsx` need the `adw-id` of the run that made the plan. |
| `adwMerge.tsx <issueNumber> <adw-id> [--target-repo owner/repo]` | Merges an `awaiting_merge` PR; started by the cron. See [Merging](#merging). |
| `adwUpgrade.tsx` | Regenerates a target repository's `.adw/` when the framework hash has drifted; started by the cron. |
| `adwRegressionAudit.tsx [--target-repo owner/repo [--clone-url <url>]]` | Files a Regression Suite audit. See [Regression Suite audit](#regression-suite-audit). |
| `adwClearComments.tsx <issueNumber> [--repo owner/repo]` | Removes ADW's comments from an issue. |
| `healthCheck.tsx <issueNumber>` | Checks the environment, git and the Claude CLI. |

Review runs nothing itself. The machine gates (static checks, unit tests, scenarios) decide first, and a gate that cannot be made green ends the run with an error, no review and no PR. The reviewer judges what a machine cannot: scope, scenario fidelity, the per-issue images of a `web` repository, the coding guidelines and the guidance for the application type. A review that still has blockers after its retries ends as `review_failed`.

## Triggers

```bash
bunx tsx adws/triggers/trigger_cron.ts      # polls every 20 seconds
bunx tsx adws/triggers/trigger_webhook.ts   # receives GitHub events
```

An issue is classified and routed to an orchestrator:

| Class | Orchestrator |
|---|---|
| `/bug`, `/feature` | `adwSdlc.tsx` |
| `/chore` | `adwChore.tsx` |
| `/pr_review` | `adwPlanBuild.tsx` |

An `adw:bug`, `adw:feature`, `adw:chore` or `adw:pr_review` label overrides the classifier, and `adw:none` keeps ADW away from the issue. The classifier answers Opt-Out for an issue that says ADW must not work it or is evidently a PRD (title `PRD: <name>`, first line `Not for ADW to implement: this Issue is a PRD.`); nothing is started and the issue is labelled `adw:none`. When the last open issue that names an open `adw:none` issue under `## Parent PRD` closes, ADW closes that PRD issue too, with one comment.

**Webhook server:**

- Port 8001 (`PORT` overrides it). If the port is taken it falls back to a random one, unless `GITHUB_WEBHOOK_SECRET` is set: then it fails, so that the Cloudflare tunnel is not silently broken.
- Endpoints: `/webhook` (events) and `/health`.
- GitHub webhook settings: content type `application/json`; events `issues`, `issue_comment`, `pull_request`, `pull_request_review`, `pull_request_review_comment`.
- With `GITHUB_WEBHOOK_SECRET` set, a request whose `x-hub-signature-256` HMAC is missing or wrong gets HTTP 401. Without it, nothing is validated.

### Dependabot PRs

[`.github/dependabot.yml`](../.github/dependabot.yml) opens weekly bump PRs for `@paysdoc/devplatform` only. ADW ignores them, because every trigger is keyed by an issue and these PRs have none. A human checks the library changelog, runs `bun install`, `bun run test`, `bun run test:unit` and `bun run lint:git-guard`, and merges.

Do not put an `adw:*` label or an ADW directive on a Dependabot PR: a PR comment reaches the webhook as an `issue_comment` event and would go through the issue-comment path. Use `@dependabot rebase` and `@dependabot recreate` instead.

## Directives

A comment on the issue that consists of one of these headings steers its workflow:

- `## Retry`: returns a `merge_blocked` workflow to `awaiting_merge`, resumes a `human_gated` or `review_failed` workflow under the same ADW ID, and restarts a `paused` one. It does nothing to a running workflow.
- `## Continue`: waives a base-branch park (a red base branch or a regression that was there before the change).
- `## Cancel`: the last resort for a stuck issue. The next cron cycle or webhook event kills the issue's agent processes, removes its worktrees and local branches, deletes its `agents/{adwId}/` directories, clears ADW's comments on the issue and puts it back in the queue.

## Merging

An orchestrator stops at `awaiting_merge`. On every cron tick each such issue is evaluated with one stateless rule:

```
gate_open = (no hitl label on the issue) OR (PR is approved)
```

The rule reads the labels as they are at that moment, not as they were when the workflow started. To hold a merge for a human, add `hitl` to the issue before the PR opens; removing it, or approving the PR, opens the gate on the next tick. To stop a merge that is already under way, post `## Cancel`.

When the gate is open the cron starts `adwMerge.tsx`, which:

1. Merges the base branch into the PR branch when the branch does not hold its tip, resolving conflicts with `/resolve_conflict`.
2. When that brought in base commits, re-runs `@regression` and the issue's own scenarios on the result. No fix loop runs.
3. Asks the forge to merge, and starts again from step 1 if the base moved on in the meantime (at most `MAX_AUTO_MERGE_ATTEMPTS` times).

Outcomes other than `completed`:

- `merge_blocked`: the merge could not be completed. `## Retry` returns the workflow to `awaiting_merge`.
- `human_gated` with `post_merge_bdd_red`: the branch passed on its own and fails combined with the base branch. Nothing is merged, and the park comment lists the base commits, the conflicted files and the failing scenarios. Fix by hand and push, then comment `## Retry`; a push alone wakes nothing. `## Continue` does not waive this park.
- `discarded`: the PR was closed without merging.

The run's output is in `logs/{adwId}/merge.log` and the re-run's proof in `agents/{adwId}/scenario-test/`.

## Single-host constraint

For a given repository, only one host may run `trigger_cron.ts` and `trigger_webhook.ts`. This is a deployment convention ([ADR-0035](../docs/adr/0035-single-host-per-repo.md)); the code does not enforce it.

The spawn lock, the PID liveness check, the heartbeat and the worktree reset are all local to one machine. Two hosts on one repository each take their own lock and both spawn an orchestrator for the same issue. The result is undefined, not merely slow: duplicate PRs, rejected pushes, worktrees reset under a running agent, and a hung-orchestrator detector that cannot see the other host's processes. No cron frequency makes this safe. For development, point the second host at a fork or a test repository.

**Detecting split-brain:**

- ADW comments on one issue with different ADW IDs.
- Two remote branches for the same issue number.

**Recovering:**

1. Stop both triggers on the host that should not be running.
2. Post `## Cancel` on every affected issue. It cleans up only on the host that processes it, so post it again if the other host comments afterwards.
3. Confirm that one host runs the triggers before resuming.

## Target repository configuration (`.adw/`)

ADW reads a target repository's commands and conventions from markdown files in `.adw/`, one `## Heading` per value. `/adw_init`, run in a Claude Code session opened in the repository, detects the language, framework and package manager and writes them. After that, the cron regenerates `.adw/` through an `adwUpgrade` PR whenever the framework changes. An application type and a `## Real Boundaries` list that the repository already has are kept.

| File | Holds |
|---|---|
| `commands.md` | Package manager, install, lint, type check, unit test, build and dev-server commands; the scenario run commands. |
| `project.md` | Project overview, relevant files, framework notes, and `## Application Type`. |
| `scenarios.md` | Scenario directories, the BDD framework, the step-definition directory and `## Real Boundaries`. |
| `providers.md` | The code host and the issue tracker. |
| `coding_guidelines.md` | The guidelines the build and review agents apply. |

`/adw_init` also runs `depaudit setup` and copies `SOCKET_API_TOKEN` and `SLACK_WEBHOOK_URL` to the repository's GitHub Actions secrets; a missing value is a warning, not a failure.

### Application type

`## Application Type` in `project.md` decides how scenarios run and what proof is collected.

- **`cli`**: scenarios run with the commands in `.adw/`.
- **`web`**: `/adw_init` installs ADW's own Playwright project in `features/` (`playwright.config.ts`, `package.json`, `.gitignore`). The configuration is identical in every `web` repository and every upgrade overwrites it. The scenario phase always uses this project, starts the dev server the repository declares under `## Start Dev Server`, and passes its address as `ADW_APPLICATION_URL`. An e2e setup the repository already has is left alone and not used.
- **`mobile:kotlincm`**: set by hand only; `/adw_init` never detects it and preserves it. It then writes the Gradle commands, the device sections of `project.md` and the `## Scenario Run Contract` that the repository's `:scenarios` module needs.

When `/adw_init` cannot decide the type it leaves the section out, and ADW parks the repository's issues until it is added by hand.

A dev server that does not start counts as a failed review: no scenario runs, and the builder receives the server's output as a blocker. On the base branch it parks the issue as `base_server_down` instead.

## Scenarios

Scenario files are always Gherkin `.feature` files, whatever the target language. `## BDD Framework` names the runner for the step definitions (`cucumber-js` by default; `behave`, `pytest-bdd`, `godog`, `cucumber-jvm`, `playwright-bdd` and other Gherkin runners are valid) and `## Step Def Directory` says where they go.

ADW's own `.adw/scenarios.md`, less its comments:

```markdown
## Scenario Directory
features/

## Run Scenarios by Tag
NODE_OPTIONS="--import tsx" bunx cucumber-js --tags "@{tag}"

## Run Regression Scenarios
NODE_OPTIONS="--import tsx" bunx cucumber-js --tags "@regression"

## Per-Issue Scenario Directory
features/per-issue/

## Regression Scenario Directory
features/regression/

## Vocabulary Registry
features/regression/vocabulary.md

## BDD Framework
cucumber-js

## Step Def Directory
features/per-issue/step_definitions

## Real Boundaries
- `subprocess` — a real ADW process started as a child process through the hermetic subprocess harness
```

`{tag}` is replaced at run time. Without `## Per-Issue Scenario Directory`, per-issue scenarios go to `## Scenario Directory`.

| Tag | Meaning |
|---|---|
| `@adw-{issueNumber}` | A scenario written for that issue. Only that issue's workflow runs it. |
| `@boundary-<name>` | The Real Boundary the scenario drives, one of those listed under `## Real Boundaries`. A per-issue scenario without a valid one fails the scenario phase. |
| `@regression` | The Regression Suite, run for every issue. |
| `@nominated` | The scenario agent's candidate for the Regression Suite: at most one per issue. |
| `@nomination-declined` | A candidate the owner declined. It is not offered again. |

The scenario agent writes one scenario per acceptance criterion that can be observed at a Real Boundary, and none, with the reason, when the issue has no such behaviour. Per-issue scenarios are removed 14 days after the issue's PR merges; for cucumber-js, cucumber-jvm and playwright-bdd the sweep then files one `adw:chore` issue that lists the step definitions no feature file uses.

### Promotion into the Regression Suite

The Regression Suite changes only by the owner's decision ([ADR-0068](../docs/adr/0068-promotion-by-nomination-and-human-decided-proposal.md)).

1. At most once a week, and only while none is open, the cron files a **Promotion Proposal**: an `adw:none` issue with a checkbox and an analysis for each `@nominated` scenario of a merged issue.
2. The owner ticks the candidates to promote and closes the proposal as completed. Closing it as not planned, ticking nothing, or leaving it open for 30 days declines them all.
3. ADW files one `adw:chore` issue that moves the approved scenarios into the suite, reworded to the Vocabulary Registry. Its PR merges without a second human gate. Declined scenarios are retagged `@nomination-declined`.

### Regression Suite audit

The audit applies the Real Boundary rule of [ADR-0067](../docs/adr/0067-scenarios-prove-only-behaviour-at-a-declared-real-boundary.md) to an existing suite. The owner starts it by hand:

```sh
bunx tsx adws/adwRegressionAudit.tsx                              # ADW's own repository
bunx tsx adws/adwRegressionAudit.tsx --target-repo owner/repo     # a target repository
```

It files one `adw:none` issue with a checkbox per regression scenario, showing the boundary the scenario really drives (or that it runs in-process), the unit test that covers the same behaviour, and a keep-or-remove recommendation. A tick means keep, and the scenarios recommended to keep are ticked in advance. The command refuses to run while an audit of the repository is still open.

Closing the audit as completed makes ADW file one `adw:chore` issue that removes the unticked scenarios, the step definitions left unused and the vocabulary phrases no scenario uses any more. Closing it as not planned, or leaving it open, changes nothing; an audit never expires.

## Troubleshooting

```bash
bunx tsx adws/healthCheck.tsx <issueNumber>   # environment, git and Claude CLI
gh auth status
claude --version
```

- A run's logs are in `logs/{adwId}/`, and each agent's raw output in `agents/{adwId}/<agent>/raw_output.jsonl`.
- Known runtime error patterns are listed in [known_issues.md](known_issues.md).
- Board automation on GitHub Projects V2 needs `GITHUB_PAT` to be a classic PAT with the `project` scope; fine-grained tokens fail silently there.
