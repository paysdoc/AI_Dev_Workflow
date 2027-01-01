# Regression Vocabulary Registry

## Scope

This registry binds the Regression Suite only: the scenarios tagged `@regression`. A Per-Issue Scenario is phrased in its issue's own terms and is never checked against it. When a scenario is promoted into the Regression Suite, its steps are reworded to these phrases, and a new phrase is registered only when none of these fits.

## Rot-Detection Rubric

A vocabulary phrase is valid for `@regression` use **only when it asserts an observable system
behaviour** — not a source-code property. Concretely, a phrase MUST NOT reference:

- File shape (does a file exist? how many lines? what extension?)
- File content via substring match (`readFileSync(...).includes(...)`)
- Structural source-file assertions (`JSON.parse(readFileSync(config.ts))`)

A phrase **may** reference the *outputs* of a system under test (state files written by an
orchestrator, recorded calls on a mock server, git artifacts produced by a phase) because those are
**artefacts**, not source files. This distinction is documented per phrase below.

## Observability Surfaces (Examples)

Scenarios in this repo can assert against the following observable surfaces:

| # | Surface | Evidence | Example |
|---|---------|----------|---------|
| 1 | State files | JSON or other structured output files written by orchestrators, CLI tools, or test fixtures | `agents/<adwId>/state.json` |
| 2 | Recorded HTTP requests | Request logs captured by a mock HTTP server fronting the system under test | mock server `getRecordedRequests()` |
| 3 | Git artefacts | Branches, commits, pushes, and worktree state produced by the system under test | `git log --oneline` on the worktree branch |
| 4 | Exit codes | Termination status of subprocesses spawned by the test harness | `spawnSync(...).status` |
| 5 | Log streams | stdout/stderr captured from spawned processes and asserted against by substring or regex | `spawnSync(...).stdout` |

## Three Permitted Execution Patterns

1. **Subprocess** — a real ADW process (an orchestrator, the workflow-init driver, a cron trigger)
   started asynchronously (`spawn` with `detached: true`, never `spawnSync`) through the hermetic
   subprocess harness described under "Smoke processes" below. The child reaches GitHub only through
   a `gh` shadow backed by the mock server, and a timeout kills its whole process group. Asserts
   against state files written by the orchestrator, recorded GitHub API calls captured by the mock
   server, the process's output, or the launches a cron made.

2. **Phase import** — `import { <phaseFn> } from 'adws/phases/<phaseFile>'`. Build a mocked
   `WorkflowConfig`, call the phase, assert state mutations visible through the config or the
   mock harness's recorded calls.

3. **Mock query** — Call `context.mockServer.getRecordedRequests()` or inspect git-mock
   interactions recorded in `RegressionWorld`. Assert against the recorded sequence without
   running any subprocess.

Only the subprocess pattern drives ADW's Real Boundary, the `subprocess` entry under `## Real Boundaries` in `.adw/scenarios.md`. The phase-import and mock-query patterns run inside the test process: the phrases registered with them, and the scenarios that use those phrases, stay as they are and are not migrated, but no new phrase is registered for either.

---

## Given — Mock Setup

| # | Phrase | Semantics | Pattern | Assertion target |
|---|--------|-----------|---------|-----------------|
| G1 | `the mock GitHub API is configured to accept issue comments` | Seeds mock-server state so POST /issues/:n/comments returns 201 | mock-query | mock server state |
| G3 | `the claude-cli-stub is loaded with manifest {string}` | Sets `MOCK_MANIFEST_PATH` env var in the harness env to the named manifest path | subprocess | stub behaviour |
| G4 | `an issue {int} exists in the mock issue tracker` | Applies an issue fixture to mock-server state for issue number N: an open issue created and last updated an hour ago, so the cron's grace period has passed, labelled `adw:feature`, which the cron's eligibility filter admits and the webhook gatekeeper routes to the SDLC orchestrator. Replaces the issue map, so the scenario holds exactly this issue, and records N in `World.seededIssues` | mock-query | mock server state |
| G5 | `no spawn lock exists for issue {int}` | Removes the spawn-gate lock file the spawn gate writes for `acme/widgets#N` (`getSpawnLockFilePath`, under `agents/spawn_locks/`), whoever holds it; a lock that is already absent is fine | phase-import | spawn-lock artefact |
| G7 | `the cron sweep is configured with empty queue` | Keeps only the issues the scenario seeded (`World.seededIssues`, set by G4) in the mock-server issue list, so the server's default fixture issues are gone and the seeded ones stay; with none seeded the list is empty and the cron probe finds no eligible issue | mock-query | mock server state |
| G10 | `the mock GitHub API is configured to return PR {int} as merged` | Patches the mock-server PR state so PR N has `merged: true` and `state: closed`, in place: every other field an earlier Given recorded for it, its head branch above all, is kept | mock-query | mock server state |
| G11 | `the worktree for adwId {string} is initialised at branch {string}` | Materialises `test/fixtures/cli-tool/` as a git repository in a temp directory under `os.tmpdir()` whose name carries the adwId: a `.gitignore` for the stub's marker, payload and invocation files, `git init -b main`, one commit under the harness identity, a bare clone of it as `origin`, fetched so `refs/remotes/origin/main` exists, and the branch checked out. Every git call uses `REAL_GIT_PATH` when set, since under the hooks the git-mock turns `clone` and `fetch` into no-ops. Registers the worktree in World, and its removal on World's cleanup list, which the `@regression` After hook runs | phase-import | worktree artefact |
| G18 | `the ADW codebase is checked out` | Background no-op; codebase is always present in the test environment. Defined in `features/regression/step_definitions/givenSteps.ts`. | mock-query | test environment state |
| G19 | `the cron is polling the target repository {string} from a host checked out at {string}` | Builds the handling cron's own launch inputs for the named target repository: its `--target-repo` args (`buildCronTargetRepoArgs`) and a launch boundary for it (`buildLaunchBoundary`), which W-RD1 hands to the Retry handler. The host is the ADW checkout the scenario runs in, so its repository needs no setup. Defined in `features/regression/step_definitions/feature-908.steps.ts` | phase-import | handler input (SUT input) |
| G20 | `a workflow for issue {int} is paused in the rate-limit queue for the target repository {string}` | Seeds a pause-queue entry for the target repo with the given issue number | mock-query / subprocess | pause-queue state artefact |
| G22 | `the rate-limit probe reports the limit has cleared` | Stubs the Claude CLI probe to return exit 0 / no rate-limit text | subprocess | stub behaviour |

---

## When — Orchestrator / Phase Invocation

| # | Phrase | Semantics | Pattern | Assertion target |
|---|--------|-----------|---------|-----------------|
| W1 | `the {string} orchestrator is invoked with adwId {string} and issue {int}` | Runs the named orchestrator as a child process through the hermetic subprocess harness (see "Smoke processes"), against the `acme/widgets` workspace the harness lays out under a temporary `TARGET_REPOS_DIR`, with `--issue-type`, `--target-repo` and `--clone-url`. The name is one of `sdlc`, `chore`, `plan`, `build`, `test`, `patch`, `merge`, `document` or `pr-review`; any other name (there is no `review` and no `init`) fails the step, listing them. Records the exit code and the output, then replays the child's GitHub writes against the mock. Fails, naming the hook it needs, in a scenario with no subprocess harness, one that carries neither `@subprocess` nor `@webhook` | subprocess | exit code + state file + recorded requests |
| W9 | `the workflow is initialised with config {string}` | Runs the init driver (`features/regression/drivers/workflowInitDriver.ts`) as a child process the way W1 runs an orchestrator: `initializeWorkflow` for the orchestrator the label names (`<script stem>-<adwId>`, such as `adwPlan-surface-01`) and for the one issue the scenario seeded, then stops. Records the exit code and the output, then replays the child's GitHub writes. Fails in a scenario without the subprocess harness | subprocess | exit code + state file + output + recorded requests |
| W10 | `the cron probe runs once` | Runs `adws/triggers/trigger_cron.ts --target-repo acme/widgets` as a child process through the hermetic subprocess harness, with the launch recorder intercepting every `bunx` launch, until its first `POLL:` line; waits for the launch it makes for a candidate and for the launches to settle, kills the process group and replays. Records no exit code: the harness killed the cron, so T5 fails after it. Fails in a scenario without the subprocess harness | subprocess | launch records + recorded requests |

W2–W8 and W11 are retired: no scenario ever ran them. Phases are driven by W-S1 and webhooks by W-WH1–W-WH5, and the numbers are not reused.

---

## Then — State / Mock / Artefact Assertions

| # | Phrase | Semantics | Pattern | Assertion target |
|---|--------|-----------|---------|-----------------|
| T1 | `the state file for adwId {string} records workflowStage {string}` | Reads `agents/<adwId>/state.json`, or failing that `.adw/state.json` under the worktree G6 or G11 registered for the adwId, and asserts its `workflowStage` field equals the expected value. Fails naming every path it tried when no state file exists. Never reads source files, whichever hooks ran. (State file is an *artefact*, not a source file — permitted read.) | subprocess / phase-import | state file artefact |
| T2 | `the mock GitHub API recorded a comment on issue {int}` | Queries recorded requests; asserts at least one POST /repos/.../issues/N/comments was captured | mock-query | recorded requests |
| T3 | `the mock GitHub API recorded a comment containing the text {string}` | Queries recorded requests; parses comment bodies; asserts one contains the expected string | mock-query | recorded requests |
| T5 | `the orchestrator subprocess exited {int}` | Reads `World.lastExitCode`; asserts it equals N. The field is `-1` until a subprocess When step (W1, W9) records an exit code, so the step fails when no subprocess ran, and after W10, which kills the cron it runs and records none. Never reads source files, whichever hooks ran. | subprocess | exit code |
| T7 | `the mock harness recorded zero PR-merge calls` | Queries recorded requests; asserts no `PUT /repos/.../pulls/:n/merge` was captured | mock-query | recorded requests |
| T8 | `the mock GitHub API recorded a PR creation for issue {int}` | Queries recorded requests; asserts a POST /repos/.../pulls was captured referencing issue N | mock-query | recorded requests |
| T9 | `the state file for adwId {string} records no error` | Reads state JSON; asserts no `error` field or `errorMessage` is set | subprocess / phase-import | state file artefact |
| T11 | `the git-mock recorded a push to branch {string}` | Reads the git-mock's invocation log, `MockContext.gitLogPath`. `setupMockInfrastructure` creates it empty per setup and points `MOCK_GIT_LOG` at it. `test/mocks/git-remote-mock.ts` appends one JSONL `{ subcommand, args, cwd }` per network subcommand it intercepts (`push`, `fetch`, `clone`, `pull`, `ls-remote`). The step asserts a `push` whose args include the branch. Fails listing the recorded invocations | mock-query | git-mock invocation log |
| T12 | `the mock GitHub API recorded an application of the {string} label on issue {int}` | Queries recorded requests; asserts a POST /repos/.../issues/N/labels whose body contains the label name was captured | mock-query | recorded requests |
| T14 | `the mock harness recorded zero comment posts on issue {int}` | Queries recorded requests; asserts no POST /repos/.../issues/N/comments was captured | mock-query | recorded requests |
| T25 | `the resumed comment is recorded on issue {int} in the target repository {string}` | Asserts a POST to `/repos/{owner}/{repo}/issues/{n}/comments` was captured on the target repo | mock-query | recorded requests |

---

## Given/When/Then — Python Fixture E2E (@python-e2e)

| # | Phrase | Semantics | Pattern | Assertion target |
|---|--------|-----------|---------|-----------------|
| G-PY1 | `the Python fixture target {string} is initialised as an ADW target repo` | Calls `setupFixtureRepo(fixtureName)` to copy `test/fixtures/<name>/` into a fresh temp git repo; stores the result on World as `pythonFixture` | phase-import | worktree artefact |
| W-PY1 | `ADW runs the scenario proof pipeline against the Python fixture for issue {int}` | Creates a temp `proofDir`, calls `loadProjectConfig(repoDir)` then `runScenarioProof(...)` over the fixture, stores `ScenarioProofResult` on World | phase-import | proof run artefact |
| T-PY1 | `the scenario proof for the Python fixture is not skipped` | Asserts `tagResults[0].skipped === false` — the `.py` step-def gate recognised the generated step defs so the run was not silently skipped | phase-import | proof run artefact |
| T-PY2 | `the scenario proof reports {int} passed and {int} failed` | Asserts `tagResults[0].counts` equals `{ passed, failed }` — the JUnit parser resolved the correct tally from the fixture's emitted report | phase-import | proof run artefact |
| T-PY3 | `the scenario proof records no blocker failures` | Asserts `hasBlockerFailures === false` | phase-import | proof run artefact |
| T-PY4 | `the proof run harvests at least {int} screenshot artifact` | Calls `harvestProofArtifacts(result.artifactsDir)`, asserts length ≥ N | phase-import | harvested image artefact |
| T-PY5 | `the composed proof comment shows the pass tally and an inline screenshot` | Calls `formatPrProofComment` with `r2Configured: true` and a fake-upload artifact list; asserts the produced markdown contains the tally and a `<details>` inline-screenshot embed | phase-import | produced comment body |
| T-PY6 | `publishing the proof posts a PR comment carrying the pass tally` | Calls `publishPrProof` with a capturing commenter; asserts the captured body contains the pass tally and `ADW_SIGNATURE` | phase-import | captured comment body |

---

## Given/When/Then — Pause Queue Reset-Time Wait (@pause-queue-reset-time)

These phrases drive the real pause-queue scanner (`scanPauseQueue`) in-process (phase-import
pattern). The Claude CLI is replaced by an injected probe exec seam, and `gh` is shadowed on `PATH`
with its comment posts replayed against the mock GitHub API. Relaunches are caught by a fixture
orchestrator or a `bunx` shadow. Every assertion targets a runtime artefact: the pause-queue state
file (`agents/paused_queue.json`), the workflow's top-level state file (`agents/<adwId>/state.json`),
the probe invocations recorded at the exec seam, the argv a relaunch records, or the requests the mock
GitHub API recorded. No step reads, greps or parses a source file, satisfying the Rot-Detection
Rubric. The definitions live in the pause-queue harness, `feature-902.steps.ts` and
`feature-902-queue.steps.ts`.

| # | Phrase | Semantics | Pattern | Assertion target |
|---|--------|-----------|---------|-----------------|
| G-PQ10 | `the Claude CLI answers the rate-limit probe with exit code {int} and {word}:` | Sets the injected probe exec seam's canned reply: the exit code, and the doc-string body on `stdout` or `stderr` | phase-import | stub behaviour (probe exec seam) |
| T-PQ7 | `the pause queue still holds the workflow for issue {int}` | Asserts the issue's entry (matched by its adwId) is present in the pause-queue state file | phase-import | pause-queue state artefact |
| T-PQ8 | `the pause queue no longer holds the workflow for issue {int}` | Asserts the issue's entry is absent from the pause-queue state file | phase-import | pause-queue state artefact |
| T-PQ9 | `the pause queue entry for issue {int} has not gained a probe failure` | Asserts the entry's `probeFailures` still equals the recorded baseline | phase-import | pause-queue state artefact |
| T-PQ18 | `the paused workflow for issue {int} is relaunched under its original adwId` | Waits (up to 10 s) for the relaunch's invocation record, written by the fixture orchestrator or, for an entry the real pause path wrote, by the `bunx` shadow; asserts its argv starts with the issue number and the entry's original adwId | phase-import | relaunch invocation record |

## Given/When/Then — Pause-Queue Ownership and Remove-Before-Spawn Resume (@pause-queue-ownership)

These phrases drive the real pause-queue modules in-process (phase-import): the scanner
(`scanPauseQueue`) and its resume path. They also drive one real
`adws/triggers/trigger_cron.ts --target-repo` subprocess. Their inputs are fixtures the steps
construct: entries seeded into the real queue state file (saved and restored around every scenario),
fixture orchestrator scripts in throwaway temp worktrees, a stubbed probe exec seam, and a spawn lock
held by a throwaway process. Every assertion targets a runtime artefact:

- the pause-queue state file `agents/paused_queue.json` (entry presence, strike count, last-probe
  time, reset time, limit type, target repository);
- the queue snapshot taken at the scanner's spawn seam;
- the launches the fixture orchestrators record;
- the probe calls recorded at the exec seam;
- the comments the mock GitHub API records.

No step reads a source file, satisfying the Rot-Detection Rubric.

`{scanning cron}` below is one of two launch identities the scenario names in prose:

- `the cron polling the target repository "<owner/repo>"`: launched with `--target-repo`; its
  identity is that repository; it is not the self-host cron.
- `the self-host cron on a host checked out at "<owner/repo>"`: launched without `--target-repo`;
  its identity is its checkout's repository; it is the self-host cron.

| # | Phrase | Semantics | Pattern | Assertion target |
|---|--------|-----------|---------|-----------------|
| G-PQ1 | `the Claude CLI answers the rate-limit probe with exit code {int} and {word}:` | Loads the rate-limit probe's injected exec stub with the exit code and the DocString as its `stdout` or `stderr` (`{word}`); every probe a later scan runs receives that reply, and each call is recorded | phase-import | probe exec stub (SUT input) |
| G-PQ14 | `another live process holds the spawn lock for issue {int} in the repository {string}` | Starts a throwaway long-lived process and takes the real per-issue spawn lock for `<repo>#<issue>` under its pid | phase-import | spawn-lock state artefact |
| W-PQ3 | `the pause-queue scanner of {scanning cron} runs two overlapping probe cycles, the second starting while the first cycle's relaunch of issue {int} is still inside its readiness window` | Starts one real scan without awaiting it; as soon as its spawn seam launches the issue's orchestrator, runs a second scan to completion, then awaits the first — real timers, no fakes | phase-import | queue state + fixture launches |
| W-PQ5 | `a cron trigger process launched with --target-repo {string} completes its first probing poll tick` | Spawns a real `bunx tsx adws/triggers/trigger_cron.ts --target-repo <repo>` with a fake PAT, blank GitHub App variables, a throwaway `TARGET_REPOS_DIR`, `PROBE_INTERVAL_CYCLES=1` and the Claude CLI stub. Waits for its startup line and then its first tick's `POLL:` or `checkAndTrigger: tick failed` line, then replays the recorded comments | subprocess | log stream + queue state + fixture launches |
| T-PQ2 | `the pause queue still holds the workflow for issue {int}` | Reads the queue state file; asserts an entry with the seeded adwId is present | phase-import | pause-queue state artefact |
| T-PQ3 | `the pause queue no longer holds the workflow for issue {int}` | Reads the queue state file; asserts no entry with the seeded adwId remains | phase-import | pause-queue state artefact |
| T-PQ6 | `the pause queue entry for issue {int} has not gained a probe failure` | Asserts the entry is still queued with `probeFailures` equal to its seeded baseline | phase-import | pause-queue state artefact |
| T-PQ14 | `the paused workflow for issue {int} is relaunched under its original adwId` | Waits for the fixture orchestrator's launch log; asserts its first launch's argv starts `[issueNumber, adwId]` | phase-import / subprocess | fixture launch log (artefact) |
| T-PQ15 | `the paused workflow for issue {int} is relaunched with the target repository {string}` | Asserts `--target-repo <repo>` is among the first launch's recorded argv | phase-import / subprocess | fixture launch log (artefact) |
| T-PQ16 | `the paused workflow for issue {int} has been relaunched {int} time(s)` | Waits (bounded) until the fixture's launch log holds exactly N launches, then asserts N | phase-import / subprocess | fixture launch log (artefact) |
| T-PQ17 | `the paused workflow for issue {int} has not been relaunched` | Waits briefly for any asynchronous launch record, then asserts the fixture's launch log holds no launch | phase-import / subprocess | fixture launch log (artefact) |

This scenario also reuses already-registered phrases, so they need no new rows: `the ADW codebase
is checked out` (G18, Background), G1, G20, G22, T14 and T25.

## Given/When/Then — Retry Directive (@retry-directive)

These phrases drive the `## Retry` directive handler in-process (phase-import pattern). The cron
path calls the real `handleRetryDirective` with the issue's seeded comments plus a trailing
`## Retry` comment and `buildRetryHandlerDeps` over the launch boundary and `--target-repo` args
G19 builds, with only its `spawnDetached` seam replaced by a recorder. Every pause-queue entry seeded
here names a throwaway recording fixture orchestrator, so anything that resumes from an entry launches
only the fixture. `gh` is shadowed on `PATH` and its `gh issue comment` posts are replayed against the
mock GitHub API, and the GitHub App variables and `GITHUB_WEBHOOK_SECRET` are blanked, so no post
reaches a real repository. The real `agents/paused_queue.json` and `agents/.auth_gate` are saved before
each scenario and restored after it. Every assertion targets a runtime artefact: the launches recorded
at the spawn seam, the fixture orchestrators' invocation logs, the pause-queue state file
(`agents/paused_queue.json`), the top-level state file (`agents/<adwId>/state.json`), the requests
the mock GitHub API recorded, or the logger output captured while the directive is handled. No step
reads, greps or parses a source file, satisfying the Rot-Detection Rubric. The definitions, G19
among them, live in `feature-908.steps.ts`, whose `@retry-directive` hooks set up and restore all of
the above.

| # | Phrase | Semantics | Pattern | Assertion target |
|---|--------|-----------|---------|-----------------|
| G-RD1 | `the latest ADW workflow comment on issue {int} names adwId {string}` | Adds a comment carrying the `**ADW ID:**` marker and the adwId in backticks, the form the handler extracts an adwId from, to the issue's comment list that W-RD1 and W-RD3 hand the handler. Uses only lowercase letters, digits and hyphens in an adwId, or the handler extracts none and a no-op row passes vacuously | phase-import | handler input (SUT input) |
| G-RD2 | `the top-level state for adwId {string} records issue {int} at workflowStage {string} with orchestrator script {string}` | Writes `agents/<adwId>/state.json` through `AgentStateManager.writeTopLevelState` with the adwId, the issue number, the stage, the `orchestratorScript` and `repoIdentity` `acme/widgets`; the After hook removes `agents/<adwId>/` | phase-import | state file artefact (SUT input) |
| G-RD8 | `the rate-limit pause queue holds an entry for adwId {string} on issue {int}` | Appends a `rate_limited` entry for the adwId and issue to the real pause-queue state file, with a temporary worktree, `--target-repo acme/widgets` and a throwaway recording fixture as `orchestratorScript`, so anything that resumes from the entry (the scanner, or a handler that delegates to it) launches only the fixture | phase-import | pause-queue state artefact |
| W-RD1 | `the cron handles the ## Retry directive on issue {int}` | Calls the real `handleRetryDirective` in-process as `trigger_cron.ts` does: the issue's seeded comments plus a trailing `## Retry` comment, and `buildRetryHandlerDeps` over G19's launch boundary and `--target-repo` args with only `spawnDetached` replaced by a recorder of each launch's command and argv. Captures the logger's output during the call, then replays the shadowed `gh issue comment` posts against the mock GitHub API | phase-import | recorded launches + state file + queue state + recorded requests + log stream |
| T-RD2 | `no orchestrator was launched for issue {int}` | Waits briefly for an asynchronous fixture launch, then asserts the count T-RD1 takes is 0 | phase-import | recorded launches + fixture invocation log |
| T-RD6 | `the rate-limit pause queue no longer holds an entry for adwId {string}` | Reads the pause-queue state file; asserts the entry G-RD8 seeded for the adwId is gone | phase-import | pause-queue state artefact |
| T-RD7 | `the rate-limit pause queue still holds the entry for adwId {string}` | Reads the pause-queue state file; asserts an entry still carries the adwId | phase-import | pause-queue state artefact |
| T-RD11 | `the top-level state for adwId {string} records a resume attempt count of {int}` | Reads `agents/<adwId>/state.json`; asserts its `resumeAttempts` | phase-import | state file artefact |

This scenario also reuses already-registered phrases, so they need no new rows: `the ADW codebase
is checked out` (G18, Background), G19 (Background), defined in `feature-908.steps.ts`, and G1.

## Given/When/Then — Rate-Limit In-Process Wait (@rate-limit-in-process-wait)

These phrases drive the in-process wait for a five-hour rate limit (phase-import): the real pure wait
policy (`decideRateLimitWait`, `adws/core/rateLimitWaitPolicy.ts`), the real phase runner (`runPhase`)
over a scripted fake phase function, and the real takeover handler (`evaluateCandidate`) and
hung-orchestrator detector (`findHungOrchestrators`). The phase runner is given an injected orchestrator
clock, whose every wait advances the pinned instant to the wait's end while keeping the runner
suspended for a short real delay, and a comment seam that records every comment it posts; `process.exit`
is trapped for the When step. The orchestrator a scenario sets up holds the real spawn lock and runs the
real heartbeat on a 20 ms tick — timers are never faked. Every assertion targets a runtime artefact: the
decision the policy returns; the attempts, waits and comments recorded at those seams, in one ordered
event log; the trapped exit code; the top-level state file `agents/<adwId>/state.json`, sampled when
every wait begins and ends; the pause-queue state file `agents/paused_queue.json`; and the decisions the
takeover handler and the detector reach. No step reads a source file, satisfying the Rot-Detection
Rubric. The definitions live in `feature-912.steps.ts`. Its hooks are keyed on
`@rate-limit-in-process-wait`: they reset its module-scoped world, save, clear and restore the pause
queue, and stop the heartbeat and remove the state directories, the `acme/widgets` spawn locks and the
throwaway worktree. A scenario that uses these phrases must carry that tag and name `acme/widgets`.

| # | Phrase | Semantics | Pattern | Assertion target |
|---|--------|-----------|---------|-----------------|
| G-RW5 | `the orchestrator's clock reads {string}` | Pins the phase runner's injected clock (`WaitClock.now`) to the instant; each wait advances it to the wait's end. Not the scanner's clock (`the cron host's clock reads {string}`) | phase-import | phase-runner clock seam (SUT input) |
| G-RW6 | `an orchestrator for issue {int} in the target repository {string} is running under adwId {string}` | Mirrors `runWithOrchestratorLifecycle`: writes the top-level state `agents/<adwId>/state.json` (stage `starting`, this process's `pid` and `pidStartedAt`, a `lastSeenAt`), takes the real spawn lock for `<repo>#<issue>` under this process, starts the real heartbeat on a 20 ms tick, and builds a `WorkflowConfig` over a throwaway worktree with no repo context. Use `acme/widgets`: the `After` hook releases that repository's spawn locks | phase-import | state file + spawn-lock artefacts |
| G-RW8 | `the {string} phase is rejected by {int} five-hour limits in a row, the first resetting at {string} and each later one five hours after the one before, and then succeeds` | Scripts N `five_hour` rejections resetting at X, X + 5 h, X + 10 h, …, then one success | phase-import | phase function (SUT input) |
| W-RW2 | `the phase runner runs the {string} phase` | Runs the real `runPhase` under the phase name over the scripted phase function, with the orchestrator clock and the recording comment seam injected and `process.exit` replaced, for the call, by a recorder that throws a sentinel the step catches. Every wait records its end, samples the top-level state when it begins and ends, runs the hung-orchestrator detector at its end, and stays suspended in real time for longer than the detector's threshold. Stops the heartbeat when the run ends | phase-import | attempt log + wait log + recorded comments + trapped exit + state file |
| T-RW4 | `the {string} phase ran {int} time(s)` | Asserts the number of attempts recorded at the scripted phase function | phase-import | recorded attempts (artefact) |
| T-RW6 | `the orchestrator waited in-process {int} times, each until the reset time reported by the rejection before it` | Asserts N recorded waits, wait k ending at the reset time scripted attempt k's rejection reported | phase-import | recorded waits at the clock seam |
| T-RW9 | `the orchestrator never exited` | Asserts the trapped `process.exit` recorded no call | phase-import | trapped exit (artefact) |
| T-RW22 | `the wait comments on issue {int} carry the attempt numbers 1 to {int}, in order` | Asserts exactly N comments, comment k carrying `**Attempt:** k` | phase-import | recorded comment bodies |
| T-RW23 | `the pause queue does not hold adwId {string}` | Reads `agents/paused_queue.json` (saved, cleared and restored around the scenario); asserts no entry for the adwId | phase-import | pause-queue state artefact |

This section also reuses already-registered phrases, so they need no new rows: `the ADW codebase is
checked out` (G18, Background) and T1 (read from `agents/<adwId>/state.json`).

---

## Given/When/Then — Surface phases and lifecycles

These rows run in-process (phase-import) through `features/regression/support/phaseRun.ts`. A phase,
or an orchestrator's lifecycle, of the production code runs against `mockForgeProviders` (an
`acme/widgets` forge that records every comment it posts, every label it applies, every pull request
it creates and every secret it sets as the HTTP calls would, answers `getDefaultBranch` with `main`,
and refuses every port method the rows do not call), the fixture worktree G11 made, and the
Claude CLI stub. `commentOnPullRequest` posts to GitHub's issue-comments endpoint for the pull
request. The stub is delivered as `<worktree>/.adw-stub-manifest.json`, copied from the manifest G3
named, because the agent runner passes no `MOCK_*` variable to it; a manifest answers per slash
command, and one that would write `.adw/state.json`, anything under `agents/` or anything beyond
the worktree is refused. The phase runs under the name the production orchestrator passes to
`runPhase`, so the stage artefacts are the production ones: `adwPlan` names no phase, and its plan
phase writes no `plan_*` stage. `adwTest` names its unit-test phase `test`; adwSdlc and adwChore
name none of the phases these rows drive, so those runs write no stage and the top-level state
keeps the `starting` W-S1 seeds. Every assertion targets a runtime artefact: the phase run's
outcome, the top-level state file (`agents/<adwId>/state.json`), the requests the mock GitHub API
recorded, the scenario proof a phase produced, or the git-mock's invocation log. No step reads a
source file, satisfying the Rot-Detection Rubric.

| # | Phrase | Semantics | Pattern | Assertion target |
|---|--------|-----------|---------|-----------------|
| G-S1 | `the worktree for adwId {string} has the plan for issue {int} committed on its branch` | Writes `specs/issue-<N>-adw-<adwId>-sdlc_planner-surface-plan.md` into the worktree G11 registered and commits it, so a build phase has the plan it reads | phase-import | worktree artefact |
| G-S2 | `a pull request {int} for issue {int} is open on the branch {string} with a review comment to address` | Replaces the mock server's pull-request and comment maps with one open pull request `N` (title `Issue <issue>`, body `Implements #<issue>`, head the branch, base `main`) and one review comment on it from `reviewer`, so the PR-review phases read the pull request and the comment they address | mock-query | mock server state |
| G-S3 | `the worktree for adwId {string} has a scenario for issue {int} committed on its branch` | Writes `features/feature-<N>.feature`, tagged `@adw-<N>`, into the worktree G11 registered and commits it, so the alignment phase finds the issue's scenarios | phase-import | worktree artefact |
| W-S1 | `the {string} phase of the {string} orchestrator runs for adwId {string}` | Builds the `WorkflowConfig` (the seeded issue, the worktree, the mock forge, the initial top-level state `starting`; `agents/<adwId>/` cleared first, since a state left behind skips a completed phase), delivers the stub, and runs `runPhase` over the phase function under the production phase name, with `process.exit` trapped and cost records kept rather than posted. Records whether it resolved, the error it threw, or the exit code it ended the process with. The phase function is called as its orchestrator calls it: the review phase with the empty scenario-proof path passed when no proof preceded it, and the scenario fix phase with the proof of a failed run of the fixture's `@review-proof` blocker tag. The scenario proof the phase left on the workflow context is recorded on the World. The orchestrator/phase pairs it drives are `plan`/`plan`, `build`/`build`, `test`/`unit test` (phase name `test`), `chore`/`review`, `chore`/`diff evaluation`, `sdlc`/`alignment`, `sdlc`/`scenario test`, `sdlc`/`scenario fix` and `sdlc`/`review`; it refuses any other pair before it builds a config | phase-import | phase run outcome |
| T-S1 | `the {string} phase run succeeded` | Asserts the recorded outcome is for that phase and the phase run resolved | phase-import | phase run outcome |
| T-S2 | `the {string} phase run failed` | Asserts the recorded outcome is for that phase, the run did not resolve and threw an error. An exit of the process, the pause or timeout path, is not a failure | phase-import | phase run outcome |
| T-S6 | `the mock harness recorded zero comment posts on issue {int} containing the text {string}` | Asserts no recorded POST to `/issues/N/comments` carries a body containing the text | mock-query | recorded requests |
| T-S7 | `the mock GitHub API recorded a comment on pull request {int} containing the text {string}` | Asserts a recorded POST to `/issues/N/comments` carries a body containing the text. Fails giving the number of comment posts recorded for that number | mock-query | recorded requests |
| T-S10 | `the {string} phase run failed with an error that names {string}` | Asserts what T-S2 asserts, and that the message of the error the run failed with contains the text | phase-import | phase run outcome |
| T-S12 | `the scenario proof records a blocker failure for the tag {string}` | Asserts the recorded scenario proof holds a result for the tag that is a blocker, ran and failed, and that the proof records blocker failures | phase-import | phase run outcome (scenario proof) |

These rows also reuse already-registered phrases, so they need no new rows: `the ADW codebase is
checked out` (G18, Background), G3, G4, G11, T1, T2, T3, T8, T11, T14 (`the mock harness recorded
zero comment posts on issue {int}`) and T-PY3 (`the scenario proof records no blocker failures`, which
reads the same recorded proof).

---

## Given/When/Then — Webhook Cron On Every Event (@webhook)

These phrases drive the real exported `dispatchWebhookEvent(req, res, rawBody, mintEventBoundary)`
in-process (phase-import pattern). The request is a fake that carries `x-github-event` and, when
signed, `x-hub-signature-256`; the response records the status code and body the dispatcher writes.
By default `mintEventBoundary` returns a fake boundary whose providers throw if touched, so no
provider is ever minted: W-WH1 to W-WH5 use it. Launches are caught by the shared launch recorder
(`features/regression/support/launchRecorder.ts`): a `bunx` shadow put first on `PATH` for the
dispatch, which records its argv and exits at once. A cron launch is a record that names
`adws/triggers/trigger_cron.ts` and `--target-repo <repository>`. Every assertion targets a runtime
artefact: the response the dispatcher wrote, the launches the recorder captured, or the cron registry
record. No step reads, greps or parses a source file, satisfying the Rot-Detection Rubric.

The definitions live in `webhookCronSteps.ts`. Every `@webhook` scenario starts with
`GITHUB_WEBHOOK_SECRET` unset, the GitHub App variables blank, `SLACK_WEBHOOK_URL` unset and
`agents/.auth_gate` cleared. Each is restored afterwards, together with the cron registry entries and
cron logs the scenario touched.

| # | Phrase | Semantics | Pattern | Assertion target |
|---|--------|-----------|---------|-----------------|
| G-WH1 | `no cron is running for the repository {string}` | Removes the repository's cron registry entry (`agents/cron/<owner>_<repo>.json`) after saving it for restoration | phase-import | cron registry artefact |
| G-WH2 | `a cron is already running for the repository {string}` | Registers the live test process as the repository's cron (`writeCronPid(<repo>, process.pid)`) after saving any existing entry for restoration | phase-import | cron registry artefact |
| G-WH3 | `the webhook secret is set to {string}` | Sets `GITHUB_WEBHOOK_SECRET`, which the dispatcher reads at call time | phase-import | SUT input (environment) |
| W-WH1 | `the webhook receives an approved review from the repository {string}` | Dispatches an unsigned `pull_request_review` event (`submitted`, `review.state` approved) naming the repository (`full_name`, `clone_url`) with the launch recorder on `PATH`, then waits until no new launch has been recorded for a quiet window | phase-import | recorded response + launch records |
| W-WH2 | `the webhook receives an approved review from the repository {string}, signed with the secret {string}` | As W-WH1, with `x-hub-signature-256` set to `sha256=` plus the HMAC-SHA256 of the raw body under the given secret | phase-import | recorded response + launch records |
| W-WH3 | `the webhook receives a {string} event with the action {string} from the repository {string}` | As W-WH1 for an unsigned event of the given type and action, carrying only the fields its branch reads (a pull request number, an issue number, a plain comment) | phase-import | recorded response + launch records |
| W-WH4 | `the webhook receives an approved review that names no repository` | As W-WH1, with no `repository` object in the payload | phase-import | recorded response + launch records |
| W-WH5 | `the webhook receives a {string} delivery whose body is not valid JSON` | As W-WH1 for an unsigned delivery of the given event type whose raw body is truncated JSON | phase-import | recorded response + launch records |
| T-WH1 | `the webhook answers {int} with the status {string}` | Asserts the recorded status code and that the recorded body is exactly the given status, so a reason such as `auth_gate_set` or `duplicate` fails it | phase-import | recorded response |
| T-WH2 | `the webhook answers {int} with the error {string}` | Asserts the recorded status code and that the recorded body is exactly the given error | phase-import | recorded response |
| T-WH3 | `exactly one cron is launched, for the repository {string}` | Waits (bounded) for a cron launch record, then asserts the recorder holds exactly one cron launch and that it names `--target-repo <repo>` | mock-query | launch records |
| T-WH4 | `nothing other than that cron is launched` | Asserts every launch the recorder captured is a cron launch: no workflow or other `bunx` launch was made | mock-query | launch records |
| T-WH5 | `no cron is launched` | Asserts the recorder captured no cron launch | mock-query | launch records |
| T-WH6 | `the cron that was already running is still the one registered for the repository {string}` | Reads the repository's cron registry record and asserts it still names the pid G-WH2 registered, so the dispatch neither replaced nor removed the running cron | phase-import | cron registry artefact |

This scenario also reuses `the ADW codebase is checked out` (G18, Background no-op), now defined in
`givenSteps.ts`.

---

## Given/When/Then — Cancel Directive (@webhook)

`## Cancel` is not an orchestrator stage: the trigger that receives the comment resets the issue's
workflow itself, in `handleCancelDirective`. No step reads a source file, satisfying the
Rot-Detection Rubric. The definition lives in `cancelDirectiveSteps.ts`.

| # | Phrase | Semantics | Pattern | Assertion target |
|---|--------|-----------|---------|-----------------|
| G-CD2 | `issue {int} holds an ADW workflow comment for adwId {string}` | Adds to the issue's comments in the mock state the comment ADW's own formatter writes when a workflow starts, which carries the adwId as the handler finds it in production. Fails for an adwId that is not made up for a scenario: the handler deletes `agents/<adwId>/` for every adwId an issue's comments name | mock-query | mock server state |

---

## Given/When/Then — ADW Labels: Opt-Out, Routing and Provisioning (@label-routing)

These phrases drive the trigger paths in-process (phase-import pattern) against a recording launch
boundary. It is a real `LaunchBoundary` built by `buildLaunchBoundary` over throwaway directories.
Its issue tracker, code host and board manager are recording fakes that answer from the issues a
scenario seeds and log every call. The webhook rows call the real exported `dispatchWebhookEvent`
with that boundary as the minted event boundary; the cron rows call the real exported
`checkAndTrigger(boundary)`. Nothing they launch runs. A `bunx` shadow put first on `PATH` records
each orchestrator launch's argv and exits at once. A recording wrapper around
`test/mocks/claude-cli-stub.ts` goes on `CLAUDE_CODE_PATH` at dispatch time, after the `@regression`
hooks have pointed it at the plain stub. Two rows start one real
`adws/triggers/trigger_cron.ts --target-repo` process with a recording `gh` shadow first on its
`PATH`. The fixture repositories (`adw-fixture/…-932`) do not exist, so a call that escapes the
harness fails fast.

Every assertion targets a runtime artefact: the launches the `bunx` shadow recorded, the Claude CLI
invocations the wrapper recorded, the recording providers' call log, the `gh label create`
invocations the `gh` shadow recorded, or the cron process's output. No step reads, greps or parses a
source file, satisfying the Rot-Detection Rubric.

The definitions live in `feature-932.steps.ts` (hooks and Givens), `feature-932-drive.steps.ts` (the
dispatches and the tick), `feature-932-observe.steps.ts` (the Thens and the real cron) and
`feature-932-world.ts` (recorders and shared state). They build on the recording boundary of
`feature-796.steps.ts` (G-LR1) and the tracker Givens of `feature-820.steps.ts`
(G-LR2, G-LR5). Around every scenario the `@label-routing` hooks reset the shared world and
save, clear and restore `GITHUB_WEBHOOK_SECRET`, `agents/.auth_gate` and `agents/paused_queue.json`.
Afterwards they kill the real cron and remove the cron registrations, spawn locks and
`agents/<adwId>/` state the scenario created.

| # | Phrase | Semantics | Pattern | Assertion target |
|---|--------|-----------|---------|-----------------|
| G-LR1 | `a launch boundary for the repository {string} whose providers record every call` | Builds a real launch boundary (`buildLaunchBoundary`) for the named repository over throwaway framework and target-repos directories. Its issue tracker, code host and board manager are recording fakes that answer from what the scenario seeds and log every call they receive | phase-import | recording providers' call log |
| G-LR2 | `issue {int} in the recording tracker carries the label {string}` | Seeds issue N with exactly that label. The recording tracker serves it to `fetchIssue`, `fetchLabels` and `listIssues`, and the W-LR webhook payloads carry it | mock-query | recording tracker state |
| G-LR5 | `issue {int} in the recording tracker is titled {string}` | Seeds issue N's title, served by `fetchIssue` and `listIssues` and carried by the webhook payloads | mock-query | recording tracker state |
| G-LR6 | `the body of issue {int} in the recording tracker reads:` | Seeds issue N's body from the doc string, served by `fetchIssue` and `listIssues` and carried by the webhook payloads. A `Blocked by #M` line makes N a dependent of M | mock-query | recording tracker state |
| G-LR9 | `the forge refuses to create labels` | Makes the `gh` shadow that W-LR6 installs record every `gh label create` and exit 1 with an HTTP 403 message, as a forge that refuses label creation does | subprocess | `gh` shadow behaviour |
| W-LR1 | `the webhook dispatches the opening of issue {int} from that boundary` | Dispatches an unsigned `issues` `opened` event through the real `dispatchWebhookEvent`, with the boundary as the minted event boundary. The event names the boundary's repository and carries the issue's seeded title, body and labels. The test process is first registered as the repository's running cron, so the webhook launches none, and the `bunx` and Claude CLI recorders go on `PATH` and `CLAUDE_CODE_PATH`. Fails unless the webhook answers `processing`. Then waits (bounded, 20 s) until the call log and the recorders have been quiet for 750 ms with no classification running | phase-import | launch records + recorded Claude CLI invocations + recording providers' call log |
| W-LR6 | `a cron trigger process is launched with --target-repo {string}` | Starts a real `bunx tsx adws/triggers/trigger_cron.ts --target-repo <repo>` process (`spawnRealCron`) with a throwaway `TARGET_REPOS_DIR` and a recording `gh` shadow first on its `PATH`. The shadow answers `gh auth token` with a fake token, records every `gh label create`, and exits 0 for everything else. Fails if the `bunx` recorder is on `PATH`, since it would swallow the launch. The process group is killed after the scenario | subprocess | recorded `gh` invocations + process output |
| T-LR2 | `exactly one ADW run was started for issue {int}` | Waits (bounded, 10 s) for a launch of issue N, then asserts the recorder holds exactly one | mock-query | launch records |
| T-LR3 | `the ADW run started for issue {int} runs the orchestrator {string}` | Asserts issue N's recorded launch runs the named script, compared relative to the checkout root | mock-query | launch records |
| T-LR5 | `the issue classifier was not consulted for issue {int}` | Asserts the Claude CLI recorder holds no such invocation | mock-query | recorded Claude CLI invocations |
| T-LR10 | `the repository {string} has each of these labels:` | Waits (bounded, 20 s) until the `gh` shadow has recorded `gh label create '<label>' --repo <repo> … --force` for every row of the one-column `label` table | subprocess | recorded `gh` invocations |
| T-LR11 | `the forge was asked to create each of these labels on the repository {string}:` | The same wait and record as T-LR10, whether or not the shadow refused the creations (G-LR9) | subprocess | recorded `gh` invocations |
| T-LR12 | `the cron trigger process launched with --target-repo {string} completes its first poll tick` | Asserts the cron W-LR6 launched is the one for that repository. Waits (bounded) for its startup line `CRON trigger (backlog sweeper) started`, then for its first `POLL:` or `checkAndTrigger: tick failed` line | subprocess | log stream (process stdout) |

This scenario also reuses `the ADW codebase is checked out` (G18, Background).

---

## Given/When/Then — Smoke processes (@subprocess)

These rows run a real ADW process as a child of the Cucumber process, through the hermetic
subprocess harness (`features/regression/support/subprocessHarness.ts`, `subprocessRun.ts` and
`subprocessDrivers.ts`). W1 runs an orchestrator, W9 the workflow-init driver
(`features/regression/drivers/workflowInitDriver.ts`) and W10 the cron trigger. Each of them fails
without the harness, and a row opts in by carrying `@subprocess` next to `@regression`. A `@webhook`
row is given the same harness, so the Givens it shares with the subprocess rows (G-SP2's claim and its
cleanup, the throwaway workspace) work there. The harness is never keyed on `@smoke` or `@surface`,
because the in-process surface rows need none.

**What the `@regression and (@subprocess or @webhook)` Before hook sets up.** A temporary root under
`os.tmpdir()` holding the child's `TARGET_REPOS_DIR` and `HOME`, the `gh` shadow's state and log, and
the `gh` shadow itself. The target workspace, `acme/widgets`, is the `test/fixtures/cli-tool/`
fixture committed on `main` under `TARGET_REPOS_DIR`, with an `origin` of
`https://github.com/acme/widgets.git` (never contacted), a local `refs/remotes/origin/main`, and a
committed `.adw-version` equal to the framework hash, which the upgrade gate would otherwise park the
issue over. It is laid out the first time a step needs it. The hook also creates a launch recorder,
saves then removes `agents/.auth_gate` (a cron child would otherwise skip its poll and SIGTERM live
orchestrators), saves `agents/paused_queue.json`, which a paused run appends to, and snapshots the
cron registry entry and log of `acme/widgets`. Teardown is on
`World.cleanup`: it kills every process group the harness started, removes the `agents/<adwId>/` and
`logs/<adwId>/` of every claimed adwId (only one made up for a scenario, `surface-…`,
`throwaway<N>-…`, a smoke file's `<name>-smoke-<N>` or a scenario's `<name>-chore-<N>`, is accepted), releases the `acme/widgets` spawn lock of every claimed issue,
restores the auth gate, the pause queue and the cron files byte for byte, disposes the launch recorder and removes the
temporary root.

**The child's environment.** It starts from the Cucumber process's own and forces: a fake but
syntactically complete `GITHUB_PAT`; `GH_TOKEN`, the GitHub App, Cost API, Slack and R2 variables and
`CLOUDFLARE_ACCOUNT_ID` set to an empty string, present rather than unset, because `dotenv` fills only
the names that are absent, from the checkout's `.env`; `COST_REPORT_CURRENCIES` set to `,`, which names
no currency once split, where an empty value would fall back to `EUR` and a completed workflow would
fetch exchange rates; `CLAUDE_CODE_PATH` set to the Claude CLI stub; the temporary `TARGET_REPOS_DIR`
and `HOME`; `ADW_TARGET_GUARDRAILS=off`; the harness git identity; and `PATH` led by the `gh` shadow,
then the launch recorder's `bunx`, then the git mock and the rest. Only the child's `PATH` is changed,
never the Cucumber process's. The child is started through the absolute path of `bunx`, so the
recorder's shadow never intercepts the harness's own launch, and every `bunx` call the child makes is
recorded instead of run. The cron's cadence variables are pinned high, so its one tick runs no sweep
against the checkout's shared state.

**The `gh` shadow** (`test/mocks/gh-cli-shadow.ts`, behind a `/bin/sh` wrapper named `gh`) answers
reads (`auth token`, `repo view`, `issue view` and `list`, `pr view` and `list`, and `api` GETs of
comments and reviews) from a forge state file written from the mock GitHub API's state before the
run, and applies its own writes to that file, so a later read in the same run sees them. Each write
(comments, label edits, issue create, edit and close, `pr create`, `merge`, `review` and `comment`,
`label create`, `secret set`, and `api -X` with POST, PATCH, PUT or DELETE) is appended to a log as
the REST request it stands for, and GraphQL is logged and answered with an empty data object. Any
other call is logged, written to stderr as `gh shadow: unsupported: <argv>` and exits 1, and fails the
step after the run even when the process swallowed the failure and exited 0. The harness replays the
log against the mock GitHub API after the child has exited, never while it runs: the child's `gh`
calls are synchronous, and one that waited on the in-process mock server would deadlock it. The
existing Then steps then see the child's writes as they see an HTTP call's.

**Landing a merge.** The shadow's forge has no git behind it, so a merge only marks the pull request
merged. Where a run's repository stands in for the remote, W1 sets `ADW_GH_LAND_PATH` to the
workspace, which it does for an orchestrator that acts on the workspace itself. The shadow then
lands each pull request the run merges, as GitHub does: the workspace's `main` and
`refs/remotes/origin/main` are fast-forwarded to the head of the merged branch before the call
returns, so what the pull request carried is where production puts it although the process then
deletes its branch and worktree. A merge that cannot fast-forward, or a workspace that is not on the
base branch, fails the call and logs nothing of it.

**The stub's manifest.** The Claude CLI stub searches its cwd and every directory above it for
`.adw-stub-manifest.json`, and the nearest one wins. G3's manifest is delivered as
`<TARGET_REPOS_DIR>/.adw-stub-manifest.json`, above the workspace and every worktree a run creates,
and under `os.tmpdir()`, so a search that starts in the ADW checkout finds none.

**The full-pipeline smoke rows.** `adw_chore_diff_verdicts`, `adw_sdlc_happy_path` and
`pause_resume_rate_limit` run W1 `chore` or `sdlc` end to end. Each manifest answers per slash
command, and its top-level `onCommitCommand` stands in for `/commit`, so every agent whose phase
commits must leave a change. `/chore` and `/feature` write the plan at
`specs/issue-<N>-adw-<adwId>-sdlc_planner-<name>.md`, where `getPlanFilePath` finds it. Worktree setup
ignores `specs/`, so the plan stays in the worktree and no commit carries it, although the commit
stand-in stages everything the worktree does not ignore. The build
agent's command and `/document` write a file; the build agent's command is `/implement`, or
`/implement-tdd` once a feature tagged `@adw-<N>` is in the worktree, as in the SDLC row.
`/scenario_writer` writes a feature tagged `@adw-<N>`, and the agents whose callers parse JSON answer
with it. No agent the manifest answers writes a step definition: with one, the scenario proof would
run the fixture's fenced scenario command, which exits 127. `/generate_branch_name` runs with the ADW
checkout as its cwd, never finds the manifest, and falls back to `<type>-issue-<N>`. The fixture's
`N/A` unit-test command yields no JUnit report, hence the `adw:unverified` label. The pause row
answers every call with a `seven_day` limit and a reset in 2100. The plan phase's rejection is
enqueued, because only `five_hour` is slept out in process (`adws/core/rateLimitWaitPolicy.ts`), so
the run records `paused` and exits 0.

**Timeouts.** An orchestrator is bounded at 120 s, the init driver at 30 s, and the cron at 60 s for
its first `POLL:` line. A process that outlives its bound fails the step with the tail of its output,
after its whole process group is killed. W10 kills the cron once it has polled and its launches have
settled, so it records no exit code, and T5 fails after it.

Every assertion reads a runtime artefact: the exit code, the process's output, the top-level state
file, the requests the mock GitHub API recorded after the replay, the launches the recorder
caught, or the branch the run worked on and the worktree it left, in the workspace's git. No step
reads a source file, satisfying the Rot-Detection Rubric. The definitions live in `subprocessSteps.ts`.

| # | Phrase | Semantics | Pattern | Assertion target |
|---|--------|-----------|---------|-----------------|
| G-SP1 | `a workflow for adwId {string} is awaiting merge of PR {int} from branch {string}` | Claims the adwId, lays out the target workspace, creates the branch on its `origin` (a commit off `main` and `refs/remotes/origin/<branch>`, so a worktree can be added for it), seeds an open mock PR N for that head branch, and writes the adwId's top-level state at stage `awaiting_merge` for `acme/widgets`, with the issue the scenario seeded when it seeded exactly one | subprocess | state file artefact + mock server state |
| G-SP2 | `a prior run for adwId {string} recorded workflowStage {string} for the repository {string}` | Claims the adwId and writes its top-level state at the given stage with the given repository identity, so a launch for `acme/widgets` finds a prior run of another repository | subprocess | state file artefact |
| T-SP1 | `the mock GitHub API recorded a merge of PR {int}` | Asserts a recorded `PUT` whose path ends in `/pulls/N/merge`; the message lists what was recorded | mock-query | recorded requests |
| T-SP2 | `the orchestrator subprocess's output contains {string}` | Asserts the combined stdout and stderr of the last process the harness ran (`World.lastOutput`) contains the text; shows the output's last 40 lines on failure | subprocess | log stream |
| T-SP3 | `the cron launched no orchestrator` | Asserts the launch recorder holds no record that runs an `adws/adw<Name>.tsx` orchestrator; other `bunx` launches, such as the guardrails probe, are not counted | subprocess | launch records |
| T-SP4 | `the {string} orchestrator was launched for issue {int}` | Asserts the name is one the harness runs and that exactly one recorded launch runs that orchestrator's script with the issue number as its first argument; keeps that launch for T-SP5 | subprocess | launch records |
| T-SP5 | `that launch named the target repository {string}` | Asserts the launch T-SP4 kept carries `--target-repo <repository>` | subprocess | launch records |
| T-SP6 | `the branch of the workflow for adwId {string} has no commit touching {string}` | Reads `branchName` from the adwId's top-level state, asserts the workspace holds that branch (`git rev-parse --verify refs/heads/<branch>`), then asserts `git log --format=%H <branch> -- <path>` in the workspace prints nothing | subprocess | top-level state file + git artefact (branch history) |

This section also reuses already-registered phrases, so they need no new rows: `the ADW codebase is
checked out` (G18, Background), G3 (its manifest is delivered as the marker above), G4 (the seeded
issue, labelled `adw:feature` and old enough for the cron's grace period), G7 (keeps the issues G4
seeded), G10 (marks the PR merged in place), W1, W9, W10, T1, T2, T3, T5, T7, T8, T9, T12, T14 and
T-S6.

## Given/When/Then — Envelope Conformance Gate and Rate-Limited Claude CLI Stub (@envelope-conformance)

These phrases drive ADW's stream-json envelope conformance gate (`adws/jsonl/`) and the regression
suite's Claude CLI stub (`test/mocks/claude-cli-stub.ts`). The gate runs as a subprocess through its
package script (`bun run jsonl:check`, exactly as CI runs it) and in-process (phase-import) through
`checkConformance`, `updateFixtureEnvelopes` and `probeClaudeJsonlSchema` over throwaway inputs. The
stub runs as a subprocess the way an agent spawns the CLI. The real Claude CLI is never spawned: the
schema probe gets a throwaway fake CLI on `CLAUDE_CODE_PATH`, and the rate-limit probe and the agent
run get the pause-queue harness's injected exec seam and a fake child process. Every input is a
throwaway copy under `os.tmpdir()`: committed fixtures are read or copied, never modified, and the
probe writes a throwaway copy of the schema, never `adws/jsonl/schema.json`. Every assertion targets a
runtime artefact: the gate's exit code and report, the per-fixture results `checkConformance` returns
(pass or fail, missing required fields by dot-path, informational unknown fields), the copy the
fixture updater rewrote, the argv the fake CLI recorded, the stub's stdout and exit code, the
rate-limit probe's classification and the agent run's result. No step reads, greps or parses a source
file, satisfying the Rot-Detection Rubric. The definitions live in `feature-909.steps.ts` and
`feature-909-tooling.steps.ts`; W-EC6, W-EC7, T-EC14 and T-EC15 live in the pause-queue harness's
`feature-902.steps.ts`.

| # | Phrase | Semantics | Pattern | Assertion target |
|---|--------|-----------|---------|-----------------|
| G-EC1 | `a copy of the committed JSONL fixture captured from a real rate limit` | Copies the committed capture of a real rate-limited session (`adws/jsonl/fixtures/session-rate-limited.jsonl`, one message per line) into a fresh throwaway directory under `os.tmpdir()`; later steps mutate and check only that copy | phase-import | fixture input (SUT input, not source) |
| G-EC2 | `a copy of the committed JSONL error-result fixture` | Copies the committed error-result fixture (`adws/jsonl/fixtures/result-error.jsonl`) into a fresh throwaway directory and records the `result` value of the copy's first message as the baseline T-EC8 compares against | phase-import | fixture input (SUT input, not source) |
| G-EC3 | `in that copy the {string} message no longer carries the field {string}` | Deletes the field, a dot-path such as `rate_limit_info.status`, from every message of the given `type` in the throwaway copy and rewrites the copy one message per line: a single-field drift, the way a CLI change arrives | phase-import | fixture input (SUT input, not source) |
| G-EC4 | `in that copy the {string} message carries {string} under its stale name {string}` | Moves the field's value to its stale name (such as `is_error` to `isError`) on every message of the given `type` in the throwaway copy that carries the field | phase-import | fixture input (SUT input, not source) |
| G-EC5 | `a copy of the api_retry system message the Claude CLI documents:` | Writes the DocString, one `system`/`api_retry` JSON line as the Claude CLI's headless documentation publishes it, as `system-api-retry.jsonl` in a fresh throwaway directory | phase-import | fixture input (SUT input, not source) |
| G-EC6 | `the Claude CLI answers the schema probe with:` | Writes a throwaway fake Claude CLI that appends its argv to a record file and prints the DocString as its stream-json output, points `CLAUDE_CODE_PATH` at it (the previous value is put back after the scenario) and copies the committed schema to a throwaway path for the probe to write. The record path is baked into the script rather than passed in a `MOCK_*` variable, which the probe's spawn environment drops | phase-import | stub behaviour (fake Claude CLI) |
| G-EC9 | `the Claude CLI answers the rate-limit probe with the committed JSONL fixture captured from a real rate limit` | Sets the rate-limit probe exec seam's reply (`probeStub.result`, from `feature-902.steps.ts`) to the committed rate-limited capture on `stdout` with exit code 1 | phase-import | stub behaviour (probe exec seam) |
| G-EC10 | `the Claude CLI answers the rate-limit probe with the Claude CLI stub's rate-limited response` | Runs the Claude CLI stub with `MOCK_RESPONSE=rate-limited` and sets the probe exec seam's reply to its stdout and exit code | subprocess | stub behaviour (probe exec seam) |
| W-EC2 | `the envelope conformance gate checks that copy` | Calls the gate's check in-process, `checkConformance(<committed schema>, <throwaway directory>)`, over the copy's directory; records the per-fixture results: pass or fail, missing required fields by dot-path, informational unknown fields, parser and extractor errors | phase-import | returned conformance results |
| W-EC4 | `the schema probe runs` | Calls `probeClaudeJsonlSchema(<throwaway schema path>)` in-process; the probe spawns the fake Claude CLI G-EC6 installed, which records the argv it receives | phase-import | recorded argv |
| W-EC6 | `the rate-limit probe runs` | Calls the real `probeRateLimit` with the injected exec seam (`probeStub.exec`, never a spawned CLI) and records its classification. Defined in `feature-902.steps.ts` | phase-import | returned probe classification |
| W-EC7 | `the same Claude CLI output is streamed through an agent run` | Streams the probe exec seam's stdout, newline-terminated, through the real `handleAgentProcess` on a fake child process (one `data` event, then `close`) and records the `AgentResult`. Defined in `feature-902.steps.ts` | phase-import | returned agent result |
| T-EC3 | `the envelope conformance gate fails` | Asserts at least one result W-EC2 recorded did not pass | phase-import | returned conformance results |
| T-EC4 | `the envelope conformance gate passes` | Asserts every result W-EC2 recorded passed | phase-import | returned conformance results |
| T-EC5 | `the envelope conformance gate reports {string} missing from the {string} message` | Asserts one of W-EC2's missing-required-field reports names the field's dot-path for that message `type`; a report with no message prefix also counts | phase-import | returned conformance results |
| T-EC6 | `the envelope conformance gate flags no field of the {string} message as unknown` | Asserts none of W-EC2's informational unknown-field reports (extra fields, or "no schema coverage") belongs to that message `type` | phase-import | returned conformance results |
| T-EC7 | `the envelope conformance gate flags none of these fields of the {string} message as unknown:` | For each `field` row of the data table, asserts no unknown-field report W-EC2 recorded for that message `type` names the field | phase-import | returned conformance results |
| T-EC9 | `the schema probe requested {string} output from the Claude CLI` | Reads the argv the fake Claude CLI recorded for the probe's last invocation; asserts `--output-format` is followed by the given format | phase-import | recorded argv |
| T-EC10 | `the schema probe requested verbose output from the Claude CLI` | Asserts the argv recorded for the probe's last invocation includes `--verbose` | phase-import | recorded argv |
| T-EC14 | `the agent run ends rate-limited` | Asserts the `AgentResult` W-EC7 recorded has `rateLimited: true`. Defined in `feature-902.steps.ts` | phase-import | returned agent result |
| T-EC15 | `the rate-limit probe reports {string}` | Asserts the verdict of the classification W-EC6 recorded (`clear`, `limited`, `failed` or `unknown`). Defined in `feature-902.steps.ts` | phase-import | returned probe classification |

G-EC9 and G-EC10 are literal phrases on purpose: a single parameterised phrase would collide with
`the Claude CLI answers the rate-limit probe with exit code {int} and {word}:`. The scenario's
`<reply>` outline column expands to G-EC9 and G-EC10.

---

## Given/When/Then — A Plan Lost With Its Worktree on Resume (@plan-lost-on-resume)

These phrases extend the subprocess pattern ("Smoke processes" above): the real SDLC orchestrator runs
twice as a child process under the same adwId, through the hermetic subprocess harness, against the
`acme/widgets` workspace the harness lays out under a temporary `TARGET_REPOS_DIR`. The Claude CLI stub
answers the planner with a plan written into the worktree and the build agent rate-limited for the
`seven_day` window, so the first run records `paused` with the plan created and nothing more. Between
the runs, W-PL1 removes the worktree and leaves its branch; the second run rebuilds the worktree from the
branch alone, which holds no plan, because a plan is never committed. The harness keeps what the first run
left: W1's second claim of an adwId leaves its state, and the `gh` shadow serves the second run the
comments the first one posted, so the second run resumes after the stage the first one reached. Every
assertion targets a runtime artefact: the state file, the comment requests the mock GitHub API recorded,
the exit code, and the workspace's worktrees and branches. No step reads, greps or parses a source file,
satisfying the Rot-Detection Rubric. The definitions live in `features/regression/step_definitions/feature-1078.steps.ts`.
The scenario needs no hook of its own: the `@regression and (@subprocess or @webhook)` hooks give it
the mock server and the subprocess harness.

| # | Phrase | Semantics | Pattern | Assertion target |
|---|--------|-----------|---------|-----------------|
| W-PL1 | `the worktree of the workflow for adwId {string} is removed, leaving its branch` | Reads the `branchName` from the adwId's top-level state, finds the worktree checked out on that branch among the workspace's worktrees (`git worktree list --porcelain`) and removes it with `git worktree remove --force`, which takes its uncommitted and ignored files with it. Fails when the state records no branch or the workspace lists no worktree on it. Then asserts that the directory is gone and that `git rev-parse --verify refs/heads/<branch>` still succeeds in the workspace. Fails without the subprocess harness, for the reason W1 does | subprocess | git artefacts (workspace worktrees and branch) |
| T-PL1 | `the mock GitHub API recorded exactly {int} comment(s) on issue {int} containing the text {string}` | Counts the recorded POSTs to `/issues/N/comments` whose JSON `body` contains the text, and asserts the count equals the expected one. Fails giving the count and, for each matching comment, the first line of its body | mock-query | recorded requests |

This section also reuses eight already-registered phrases, so they need no new row: `the ADW codebase is
checked out` (G18, Background), `the claude-cli-stub is loaded with manifest {string}` (G3), `an issue {int}
exists in the mock issue tracker` (G4), `the {string} orchestrator is invoked with adwId {string} and issue {int}`
(W1), `the state file for adwId {string} records workflowStage {string}` (T1), `the mock GitHub API recorded a
comment containing the text {string}` (T3), `the orchestrator subprocess exited {int}` (T5) and `the mock harness
recorded zero comment posts on issue {int} containing the text {string}` (T-S6).

---

## Given/When/Then — Cost Records, the Cost API and Worker Deploy Detection (@cost-records)

These phrases drive the deploy workflow's change detection: a throwaway git repository laid out like
ADW's (a default branch, a release branch, both Workers' files and a copy of
`.github/workflows/deploy-workers.yml`) receives a release merge, and a port of `dorny/paths-filter`'s
push-event path runs in a checkout of it. The workflow file is the system under test's configuration:
its push trigger and the `dorny/paths-filter` step's inputs and filters are executed against the push,
never asserted on. Every git command runs with the host's git configuration switched off and through
the `PATH` captured when the module loads, so the `@regression` git-mock, which turns `clone` and
`fetch` into no-ops, never intercepts it.

Every assertion targets a runtime artefact: git's diff of the throwaway repository, or the change
detection's outcome. No step reads, greps or parses a source file to assert on it, satisfying the
Rot-Detection Rubric. The definitions live in `feature-936-deploy.steps.ts`, with its helpers
`feature-936-throwawayRepo.ts`, `feature-936-pathsFilter.ts` and `feature-936-workflowConfig.ts`. Its
state is module-scoped and is reset or released by a hook keyed on `@cost-records`.

| # | Phrase | Semantics | Pattern | Assertion target |
|---|--------|-----------|---------|-----------------|
| G-CR10 | `a throwaway repository whose default branch is {string} and whose {string} holds the previous release` | Creates a git repository in a temp directory on the default branch, holding a README, each Worker's `wrangler.toml` and a source file, and a copy of the checkout's `.github/workflows/deploy-workers.yml`; commits it as the previous release and branches the release branch from it. The `@cost-records` After hook removes it | phase-import | git artefact (throwaway repository) |
| G-CR11 | `a commit on {string} that is not yet on {string} changes {string}` | Fails unless the two names are the repository's default and release branches, then commits a change to the file on the default branch | phase-import | git artefact (throwaway repository) |
| G-CR12 | `a( later) pull request that changes {string} has been merged into {string} with a merge commit` | Fails unless the name is the default branch, then commits the change on a fresh `feature-<n>` branch off it and merges that branch back with `--no-ff`, as a pull-request merge lands | phase-import | git artefact (throwaway repository) |
| W-CR4 | `{string} is merged into {string} with a merge commit, the way releases are merged` | Fails unless the two names are the default and release branches, then merges the default branch into the release branch with `--no-ff` and records the push: the release branch's commit before and after the merge | phase-import | git artefact (merge commit) |
| W-CR5 | `the change-detection step of the deploy workflow runs for the push of that merge to {string}` | Fails unless the name is the release branch, then clones the throwaway repository and runs the deploy workflow's change detection in the clone for the recorded push: the workflow's push trigger decides whether it fires, then the port of `dorny/paths-filter`'s push-event path evaluates the step's `base` and `ref` inputs against the push event, finds the changed files (git fetches, merge-base deepening, `git diff --name-only`) and matches them against the step's filters. Records `not-triggered`, `failed` (a git command or ref the action would fail on) or `completed` with each Worker marked or not | phase-import | change-detection outcome (artefact) |
| W-CR6 | `the change-detection step of the deploy workflow runs for the push of that merge to {string} in a checkout that holds only the pushed commit` | As W-CR5, in a checkout that holds only the pushed commit, fetched at depth 1, as `actions/checkout` makes by default | phase-import | change-detection outcome (artefact) |
| T-CR18 | `the change detection marks the {string} Worker for deployment` | Asserts the outcome W-CR5 or W-CR6 recorded is `completed` with the Worker's filter marked | phase-import | change-detection outcome (artefact) |
| T-CR19 | `the change detection leaves the {string} Worker out of the deployment` | Asserts the workflow was not triggered, or the outcome is `completed` with the Worker's filter not marked | phase-import | change-detection outcome (artefact) |
| T-CR20 | `the change detection either fails or marks the {string} Worker for deployment` | Asserts the outcome is `failed`, or `completed` with the Worker marked: never a silent skip | phase-import | change-detection outcome (artefact) |

---

## Given/When/Then — Dead-Orchestrator Takeover and Startup-Failure Logging (@dead-orchestrator-takeover)

These phrases drive what an orchestrator that dies during startup leaves behind. The startup rows are
subprocess: they launch the real orchestrator script the way the cron does, with a Claude CLI that
exists but is not executable. Every assertion targets a runtime artefact: the orchestrator's execution
log `agents/<adwId>/<orchestrator>/execution.log` and the launched orchestrator's exit code. No step
reads, greps or parses a source file, satisfying the Rot-Detection Rubric.

The definitions live in `feature-959-startup.steps.ts`, with their helpers in `feature-959-world.ts`,
`feature-959-boundary.ts` and `feature-959-processes.ts`; G-DT1 is defined in `feature-796.steps.ts`,
and G-DT2 in `feature-820.steps.ts`. The hooks in `feature-959.steps.ts` are keyed on
`@dead-orchestrator-takeover`: they set up the mock infrastructure, save, clear and restore `agents/paused_queue.json` and `agents/.auth_gate`, kill the
stand-ins and end the in-process PR review, release the issues' spawn locks under both the boundary's
and the checkout's repository, and remove each adwId's state and log directories. A scenario that uses
these phrases must carry that tag. Issue numbers must be distinct across the run, because launches,
locks and the cron's `processedSpawns` are keyed by issue. An adwId uses only lowercase letters, digits
and hyphens. The repository the boundary names must not exist (`adw-fixture/void-959`); the startup
rows' target is the fictional `acme/widgets`.

| # | Phrase | Semantics | Pattern | Assertion target |
|---|--------|-----------|---------|-----------------|
| G-DT1 | `a launch boundary for the repository {string} whose providers record every call` | Builds the recording launch boundary through the real `buildLaunchBoundary`. Its issue tracker and code host answer from an in-memory fixture (issues, labels, comments, states, created and updated times, pull requests) and record every call, and no call reaches a forge. Defined in `feature-796.steps.ts` | phase-import | recording providers (SUT input) |
| G-DT2 | `issue {int} in the recording tracker carries the label {string}` | Sets the issue's labels in the recording tracker's fixture to that one label. Fails unless G-DT1 ran first. Defined in `feature-820.steps.ts` | phase-import | recording tracker fixture (SUT input) |
| G-DT13 | `the Claude CLI that ADW is configured to run exists but is not executable` | Writes a shell script without the execute bit into a temporary directory. W-DT4 hands its absolute path to the launched orchestrator as `CLAUDE_CODE_PATH`, so the pre-flight check rejects it | subprocess | launched orchestrator environment (SUT input) |
| W-DT4 | `the orchestrator {string} is launched as the cron launches it, for issue {int} under adwId {string} and the target repository {string}, with its output discarded` | Spawns the real orchestrator script from the ADW checkout as `bunx tsx <script> <issue> <adwId> --target-repo <repo>`, detached, with its stdio ignored, G-DT13's CLI as `CLAUDE_CODE_PATH` and the GitHub App variables blanked. Removes `agents/<adwId>` first unless G-DT14 seeded its log. Waits, bounded, for the child to exit and records its exit code in `World.lastExitCode`, which T5 reads | subprocess | exit code + execution log artefact |
| T-DT7 | `the execution log of the {string} for adwId {string} records the error that stopped its startup` | Reads `agents/<adwId>/<orchestrator>/execution.log` and asserts it holds a line, timestamped at or after the launch, that names G-DT13's non-executable path: the path the pre-flight check rejected | subprocess | execution log artefact |

This section also reuses already-registered phrases, so they need no new rows: `the ADW codebase is
checked out` (G18, Background) and T5 (the exit code W-DT4 records).

---

## Given/When/Then — An Orchestrator That Loses an Issue's Spawn Lock (@spawn-lock-loser)

These phrases pin what an orchestrator that loses an issue's spawn lock leaves behind, and how the cron
relaunches a timed-out workflow whose relaunched orchestrator is still starting up or has died during
startup. The `@subprocess` rows extend the subprocess pattern ("Smoke processes" above): the real SDLC
orchestrator runs as a child process through the hermetic subprocess harness, against the `acme/widgets`
workspace, either invoked directly (W1) or exactly as the cron launched it (W-SL1 replays the launch W10
recorded), while G-PQ14's throwaway process holds the issue's spawn lock. Every assertion targets a
runtime artefact: the top-level state file `agents/<adwId>/state.json` (its fields, its content and its
modification time), the spawn-lock record under `agents/spawn_locks/`, the orchestrator's execution log
`agents/<adwId>/<orchestrator>/execution.log`, the exit code and the recorded launches. No step reads,
greps or parses a source file, satisfying the Rot-Detection Rubric. The definitions live in
`features/regression/step_definitions/feature-1105.steps.ts`. The `@regression` and
`@regression and (@subprocess or @webhook)` hooks give the `@subprocess` rows the mock server and the
subprocess harness. The file's own `After` hook is keyed on `@spawn-lock-loser`, which a scenario that
uses these phrases must carry, and only resets the file's state.

| # | Phrase | Semantics | Pattern | Assertion target |
|---|--------|-----------|---------|-----------------|
| G-SL1 | `the top-level state for adwId {string} records the process holding the spawn lock for issue {int} as its orchestrator, at workflowStage {string}` | Reads the spawn-lock record for `acme/widgets#<issue>` (`readSpawnLockRecord`) and fails unless one exists, so G-PQ14 runs first. Claims the adwId and writes `agents/<adwId>/state.json` through `AgentStateManager.writeTopLevelState`: the adwId and the issue, the stage, `adws/adwSdlc.tsx` as `orchestratorScript`, the `acme/widgets` repository identity, the `pid` and `pidStartedAt` the lock records, and a `lastSeenAt` of now. Keeps the file's content and modification time for T-SL2 | subprocess | state file artefact + spawn-lock artefact (SUT input) |
| G-SL2 | `the prior run for adwId {string} has used {int} resume attempt(s)` | Writes `resumeAttempts` into the adwId's top-level state through `AgentStateManager.writeTopLevelState`, which keeps every other field. Fails unless a prior run (G-SP2) was seeded for the adwId first | subprocess | state file artefact (SUT input) |
| W-SL1 | `the orchestrator the cron launched for issue {int} runs` | Takes the orchestrator launch for the issue that the subprocess harness's launch recorder holds from W10, and fails unless there is exactly one. Claims the issue, then runs that argv, `tsx <script> <issue> <adwId> …`, with the real `bunx` as a child process through the hermetic subprocess harness against the `acme/widgets` workspace, with a 120 s timeout, so the orchestrator classifies the issue itself. Records the exit code, which T5 reads, and the output, then replays the child's GitHub writes. Fails without the subprocess harness, as W1 does | subprocess | exit code + state file + execution log artefacts |
| T-SL1 | `the execution log of the {string} for adwId {string} records that the spawn lock for issue {int} is held by the pid of the process holding it, exiting without running a phase` | Reads `agents/<adwId>/<orchestrator>/execution.log`, which the orchestrator wrote at runtime, and asserts it holds `Spawn lock for issue #<issue> is held by pid <pid>; exiting without running a phase`, where `<pid>` is the one the issue's spawn-lock record names. Fails naming the path when the log does not exist | subprocess | execution log artefact + spawn-lock artefact |
| T-SL2 | `the orchestrator subprocess did not write the top-level state for adwId {string}` | Asserts `agents/<adwId>/state.json` still holds exactly the content G-SL1 kept and still has the modification time it kept, so no write reached the file, not even one that changed nothing. Fails unless G-SL1 seeded the adwId in the same scenario | subprocess | state file artefact |
| T-SL3 | `the top-level state for adwId {string} records the pid and start time of the process holding the spawn lock for issue {int}` | Reads `agents/<adwId>/state.json` and asserts its `pid` and `pidStartedAt` equal the `pid` and `pidStartedAt` the issue's spawn-lock record holds | subprocess | state file artefact + spawn-lock artefact |

This section also reuses already-registered phrases, so they need no new rows: `the ADW codebase is
checked out` (G18, Background), G4, G5, G-PQ14 (as a Given and as a When; its holder and lock are
released through World's cleanup list), G-CD2 (the adwIds are `throwaway1105-…`, made up for the
scenario), G-SP2, W1, W10, T-SP4, T1, T5 and T-RD11.

---

## Given/When/Then — Web Repositories on ADW's Playwright Project (@web-playwright-project)

These phrases drive the two real code paths that put a `web` repository's Gherkin on the Playwright
project ADW owns (`features/package.json` and `features/playwright.config.ts`, written from
`templates/playwright/`). Every row is phase-import, over throwaway fixtures under `os.tmpdir()`:

1. `executeUpgrade` over a throwaway target repository. The `/adw_init` agent is stubbed to write the
   `.adw/` files a row scripts, and every forge, push and pull-request dependency is a recorder. The
   real `syncDeclaredScenarioProject` syncs and installs ADW's Playwright project with stand-in `npm`
   and `npx` leading `PATH`.
2. `executeScenarioTestPhase` over a throwaway workflow worktree whose `.adw/` the rows describe. The
   stand-in `npm`, `npx`, scenario command and dev server record every run: its argv, working directory
   and `ADW_` variables, the packages the adjacent `package.json` names, and the dev server's answers
   before and after the run.

Only the fresh-repository scenario, tagged `@host-only`, uses the real `npm` and `npx`, the npm
registry and a real Chromium; it needs network access, so the Docker leg leaves it out and only the
host job runs it. Every assertion targets a runtime artefact: the upgrade's result, the stand-ins' call
log, the scenario proof the phase returned, the JUnit report a run wrote, and the dev server's request
log. The Playwright template and the `.adw/` files a row writes are inputs to the system under test. No
step asserts on a source file, satisfying the Rot-Detection Rubric.

The definitions live in `feature-992-phase.steps.ts` and `feature-992-fresh.steps.ts`, with their helpers
in the upgrade harness of `feature-931.steps.ts`, the other `feature-992-*` files, `feature-929-workflow.ts`,
`feature-988-world.ts`, `feature-988-commands.ts` and `feature-991-project-md.ts`. The hooks are keyed
on `@web-playwright-project`, so a scenario that uses these phrases must carry that tag. `Before`
resets the upgrade world, the shared workflow world and this feature's state; `After` disposes of
the stand-ins and removes the throwaway directories and `agents/<adwId>`.

| # | Phrase | Semantics | Pattern | Assertion target |
|---|--------|-----------|---------|-----------------|
| G-WP10 | `a workflow for issue {int} whose worktree's {string} declares the application type {string}` | Builds a throwaway workflow for the issue: a `WorkflowConfig` over a fresh temp git worktree whose recording launch boundary stands for the fictional `adw-fixture/void-992`. It models the `.adw/` `adw_init` writes for the type, written just before the phase runs. For a type whose runner mode is ADW's Playwright project it also writes that project's files and a lockfile with no `node_modules`, as a checkout of a regen commit holds them. The file named must be `.adw/project.md` | phase-import | workflow config + worktree fixture (SUT input) |
| G-WP11 | `the worktree's {string} starts a dev server that answers on its health check path` | Sets `.adw/commands.md`'s `## Start Dev Server` to the stand-in dev server, a Node program on `{PORT}` that logs `listening <port>`, each `GET <path>` and `stopped`, and sets its `## Health Check Path` | phase-import | workflow config (SUT input) |
| G-WP15 | `the worktree holds a feature tagged {string} in {string} and steps for it in {string}` | Writes a one-scenario feature carrying the tag in the feature directory and a step file for it in the step directory, so the phase finds scenarios and step definitions for the tag | phase-import | worktree fixture (SUT input) |
| G-WP18 | `{string} is a stand-in that records each run, exits 0, and writes a JUnit report in which one scenario fails` | As G-WP17, except that the report for the workflow's issue tag carries one failing scenario while the process still exits 0 | phase-import | stub behaviour (stand-in toolchain) |
| G-WP20 | `a web application repository never initialised by ADW, whose dev server serves a page titled {string} at {string} and answers {string} with status {int}` | Creates a throwaway repository whose `package.json` and dev-server program, a small Node HTTP server serving an HTML page with the title at `/` and the status at the health path, are committed. Switches the scenario to the real `npm` and `npx`, which needs network access (`@host-only`) | phase-import | target repository fixture (SUT input) |
| G-WP21 | `the {string} agent writes a complete ADW configuration whose {string} declares the application type {string} and whose {string} starts that dev server` | As G-WP6, the agent also writing `.adw/commands.md` and `.adw/scenarios.md` as `adw_init` would for the type, with `## Start Dev Server` running G-WP20's dev server on `{PORT}` | phase-import | stub behaviour (scripted init agent) |
| G-WP22 | `the framework upgrade has regenerated the repository's ADW configuration` | W-WP1 as a precondition with the real toolchain. The upgrade runs the real `npm install` and `npx playwright install chromium` in `features/`, and the step fails unless the upgrade completed. 600 s timeout | phase-import | upgrade result |
| G-WP23 | `a workflow for issue {int} has a worktree checked out fresh from the regen commit` | Builds the throwaway workflow and points it at a fresh clone of the repository at the regen commit. The clone uses the real git, since the `@regression` git mock no-ops `clone`. Fails unless the clone holds `features/package-lock.json` and no `features/node_modules` | phase-import | workflow config + git artefact (clone) |
| G-WP24 | `the worktree holds a feature tagged {string} in {string} with these scenarios, and steps for them in {string} written with {string} from {string}:` | Writes a feature with one scenario per table row, and a step file whose steps use the registration function (`createBdd()`) from the library (`playwright-bdd`): the `page` fixture opens a path and expects a title, or the `request` fixture requests a path and expects a status | phase-import | worktree fixture (SUT input) |
| W-WP3 | `the workflow's scenario test phase runs` | Writes the worktree's `.adw/` files. Loads the project config and the application profile the declared type maps to, as `initializeWorkflow` does, and allocates a port for `applicationUrl`. Runs the real `executeScenarioTestPhase(config)` with the stand-ins leading `PATH` (the real toolchain for the `@host-only` row) and `NODE_OPTIONS` cleared. Records the scenario proof it returned. 300 s timeout | phase-import | returned scenario proof + stand-in call log |
| T-WP19 | `the scenario proof records the tag {string} as passed` | Asserts the returned proof ran the tag and that its result passed and was not skipped, showing the run's exit code and output otherwise | phase-import | returned scenario proof |
| T-WP20 | `the JUnit report of the run for the tag {string} is at the path ADW gave it, and records these scenarios as passed:` | Asserts the report exists at the proof's report path for the tag and records every scenario in the table as passed. Playwright names a case `<feature> › <scenario>` | phase-import | JUnit report (run artefact) |
| T-WP21 | `the JUnit report attaches exactly one image to {string}, and that image is in the scenario proof's artifacts directory` | Asserts the scenario's case lists exactly one image attachment, that the image exists, and that it lies inside the proof's `artifactsDir` | phase-import | JUnit report + proof artefacts |
| T-WP22 | `the JUnit report attaches no image to {string}` | Asserts the scenario's case lists no image attachment | phase-import | JUnit report (run artefact) |
| T-WP23 | `the dev server ADW started served {string} during the run` | Asserts the dev server's request log holds `GET <path>` | phase-import | dev server log |

This section also reuses already-registered phrases, so they need no new rows: `the ADW codebase is
checked out` (G18, Background) and `the scenario proof records a blocker failure for the tag {string}`
(T-S12).

---

## Given/When/Then — The "mobile:kotlincm" Descriptors adw_init Writes (@kotlincm-descriptors)

These phrases prove that the `.adw/` descriptors `adw_init` writes for a hand-set `mobile:kotlincm`
carry a repository from its bootstrap issue through ADW. A real `adwSdlc` orchestrator process runs
through the hermetic subprocess harness over throwaway fixtures under `os.tmpdir()`, with stand-in
device tools (`avdmanager`, `emulator`, `adb`, `xcrun`) leading its `PATH` (subprocess).

The fixtures are inputs to the system under test: the `.adw/` files, derived from what
`.claude/commands/adw_init.md` tells the agent to write; the stand-in scripts; and the target
repositories. Every assertion targets a runtime artefact: the workflow's top-level state and execution
log, and the comments the process posted.

The definitions live in `feature-1044-baseline.steps.ts` (G-KC2, T-KC5, T-KC6), `feature-990.steps.ts`
(G-KC3, W-KC2) and `feature-990-baseline.steps.ts` (T-KC4, T-KC7, T-KC8). Their helpers are
`feature-1044-prompt.ts`, `feature-1044-world.ts`, `feature-990-run.ts`, `feature-990-devices.ts`,
`feature-990-manifest.ts`, `feature-990-world.ts`, `feature-990-read.ts`, `feature-990-scripts.ts`,
`feature-990-target.ts`, `feature-989-comments.ts`, `feature-929-comments.ts` and
`feature-962-parameters.ts`, which defines the `{reportedStepStatus}` parameter type.

The hooks are keyed on `@kotlincm-descriptors`, so a scenario that uses these phrases must carry that
tag. `Before` resets the shared workflow world and the `@web-playwright-project` state; for a scenario
whose steps run an orchestrator it also brings up the mock infrastructure and the subprocess harness.
`feature-931.steps.ts`'s upgrade hooks key on the tag too. `After` tears the harness down, restores `ADW_UNIT_TEST_REPORT_PATH`, restores `CLAUDE_CODE_PATH` unless the
`@regression` teardown already has, disposes of the stand-ins, and removes the throwaway directories
and `agents/<adwId>`.

| # | Phrase | Semantics | Pattern | Assertion target |
|---|--------|-----------|---------|-----------------|
| G-KC2 | `a target repository whose default branch {string} holds the {string} that {string} writes for the application type {string}, and no manifest and no Gradle wrapper yet` | Describes the orchestrator row's target repository. Its base branch holds the `.adw/` files `adw_init.md` tells the agent to write for the hand-set type with no manifest, and none of the fixture's application files (`package.json`, `tsconfig.json`, `src`). Nothing is committed until W-KC2. Branch `dev`, directory `.adw/`, command `adw_init` | subprocess | target repository fixture (SUT input) |
| G-KC3 | `a workflow of the {string} orchestrator for issue {int} in that repository` | Claims the adwId `throwaway<N>-bdd990` and the issue in the subprocess harness. Seeds the issue in the mock forge (open, an hour old, labelled `adw:feature`) and points the `gh` shadow at the mock server | subprocess | mock server state (SUT input) |
| W-KC2 | `the workflow runs` | Commits the described target repository to its base branch, and writes the recorder scripts and the Claude CLI stub's manifest (SDLC answers for the issue and adwId). Runs the real orchestrator with `bunx tsx` through the subprocess harness, with `CLAUDE_CODE_PATH` at the recorder that logs each agent's start, and with stand-in `avdmanager`, `emulator`, `adb` and `xcrun` leading `PATH`, so that the real device lifecycle of the repository's platforms boots devices that exist nowhere. Records the exit code and output, and hands the comments the process posted to the recording tracker. 340 s timeout | subprocess | exit code + state files + recorded comments |
| T-KC4 | `the workflow's state records that the baseline passed on the base branch {string}` | In the workflow's top-level state, `baseline` is `passed` on the branch, its commit is the branch's tip, and it holds the time it was recorded | subprocess | state file artefact |
| T-KC5 | `the baseline's {string} check {reportedStepStatus} on the base branch {string} with a Gradle command` | From the execution log, the baseline checked the branch out and logged `Base branch check passed: <check> — <command>` with a command running `./gradlew`. Only `passed` is accepted | subprocess | log stream (execution log) |
| T-KC6 | `the baseline started no dev server on its worktree of the base branch {string}` | The baseline checked the branch out; the dev-server recorder holds no start on a worktree of the base branch; and the execution log holds no `Base branch dev server` line | subprocess | recorded server events + execution log |
| T-KC7 | `the plan phase ran after the baseline` | The execution log's `Baseline green on …` line is no later than the first planning agent start the recorder logged | subprocess | execution log + recorded agent starts |
| T-KC8 | `no park comment was posted on issue {int}` | No comment the workflow posted on the issue is headed `ADW Parked` | subprocess | recorded comments (mock forge) |

This section also reuses `the ADW codebase is checked out` (G18).

---

## Given/When/Then — The Planner Runs the Framework Checkout's Planning Commands (@framework-planning-commands)

These phrases prove that the planner of an issue in a target repository runs the planning command the
framework checkout has for the issue's type, from the copy worktree setup put in the worktree. They
drive two production entry points in-process (phase-import pattern): worktree setup, as
`initializeWorkflow` runs it on a new worktree of the `--target-repo` path (the real
`copyClaudeAssetsToWorktree`, then the real `ignoreSpecsInWorktree`), and the plan phase of the `plan`
or `chore` orchestrator, through W-S1.

Their inputs are fixtures under `os.tmpdir()`. The worktree is the fixture worktree G11 makes for
`acme/widgets`. The framework checkout is a throwaway git repository whose three planning commands
each have text of their own (G-FP2). The Claude CLI is a stand-in (`feature-1104-cli.ts`): for each
run it records, outside the worktree, its working
directory, its prompt, the slash command the prompt opens with, and the command file
`<cwd>/.claude/commands/<name>.md` as it was when the run started. It then hands the run to the
generic stub, so the manifest G3 named still answers.

The command file a run recorded is the planning command that the Claude CLI expands the planner's
prompt from: what ADW handed the planner. It is a run artefact.
Every assertion targets a runtime artefact: the phase run's outcome, the planning
commands worktree setup left in the worktree, and the stand-in's records of the planner's run (where
it ran, the prompt ADW started it with, and the planning command it ran). A framework checkout's
command file is read only as the input worktree setup copied: the expected value a recorded copy or
run is compared with. No step asserts a property of a source file, satisfying the Rot-Detection
Rubric.

The definitions live in `features/regression/step_definitions/feature-1104.steps.ts` (G-FP1, G-FP2,
W-FP1 and T-FP1–T-FP3). Their helpers are `feature-1104-cli.ts` and `feature-995-prompt.ts`.

The hooks are keyed on `@framework-planning-commands and @surface`, so a scenario that uses these
phrases must carry both tags. `Before` resets this feature's state, installs the stand-in, puts its
removal on the World's cleanup list, and names its script as `World.claudeCliStandIn`;
`pointClaudeCodeAtStub` points `CLAUDE_CODE_PATH` at that script when the phase runs. The
`@regression` hooks bring up the mock infrastructure and run the cleanup list.

| # | Phrase | Semantics | Pattern | Assertion target |
|---|--------|-----------|---------|-----------------|
| G-FP1 | `issue {int} in the mock issue tracker is titled {string} and its body says {string}` | Replaces the title and body of the issue G4 seeded in mock-server state, keeping its other fields, and keeps them for T-FP3. Fails when the mock issue tracker holds no such issue, so G4 must come first. The plan phase reads the issue when it runs, so the planner is handed this title and body | mock-query | mock server state (SUT input) |
| G-FP2 | `a framework checkout whose planning commands {string}, {string} and {string} each have text of their own` | Makes a throwaway git repository under `os.tmpdir()` on `main`, whose `origin` is `https://github.com/acme/framework.git`, and commits `.claude/commands/<name>.md` for each named command: `target: false` frontmatter and a line that names the command, so no two texts are alike and a copy taken from the wrong file shows. Fails when the three commands are not three different ones. Puts the repository's removal on the World's cleanup list. It is the framework checkout W-FP1 copies from | phase-import | framework checkout fixture (SUT input) |
| W-FP1 | `worktree setup runs in the worktree for adwId {string} from that framework checkout` | Runs worktree setup as `initializeWorkflow` does on a new worktree of the `--target-repo` path: the real `copyClaudeAssetsToWorktree` in-process, with the worktree G11 registered for the adwId, a real `GitContext` for `acme/widgets` and the framework checkout G-FP2 or G-FP3 named as `frameworkRepoRoot`, then the real `ignoreSpecsInWorktree`. Fails when no framework checkout was named | phase-import | worktree + git artefacts |
| T-FP1 | `the worktree for adwId {string} holds the planning commands {string}, {string} and {string} as the framework checkout has them` | Asserts that each named command's `.claude/commands/<name>.md` in the worktree G11 registered holds exactly the framework checkout's text of that command, the input W-FP1 copied. Fails naming each command whose copy differs or is missing | phase-import | worktree artefact (the planning commands worktree setup copied) |
| T-FP2 | `the planner of the workflow for adwId {string} ran the {string} planning command as the framework checkout has it` | From the stand-in Claude CLI's run records, takes the one run whose prompt opens with a planning command (`/feature`, `/bug` or `/chore`) and asserts that it ran in the worktree G11 registered, opened with the named command, and found in its worktree, when it started, a command file equal to the framework checkout's text of that command. Fails listing the runs the stand-in served, or saying whose text the planner ran instead: another command's, the older copy G-FP4 committed, or none | phase-import | recorded CLI run (the stand-in's record of the planner's run) |
| T-FP3 | `the planner of the workflow for adwId {string} was handed the number of issue {int}, its adwId and the issue's title and body` | From the same planner run, reads back the arguments of the prompt ADW started it with, which ADW single-quotes (`argumentsOf`), and asserts there are four: the issue number, the adwId, an issue JSON whose `title` and `body` are those G-FP1 set, and the Parent PRD path, which is empty when none was delivered and is not checked | phase-import | recorded CLI run (the prompt ADW started the planner with) |

This section also reuses already-registered phrases, so they need no new rows:

- `the ADW codebase is checked out` (G18, Background)
- `the claude-cli-stub is loaded with manifest {string}` (G3)
- `an issue {int} exists in the mock issue tracker` (G4)
- `the worktree for adwId {string} is initialised at branch {string}` (G11)
- `the {string} phase of the {string} orchestrator runs for adwId {string}` (W-S1, over its `plan`/`plan` and `chore`/`plan` pairs)
- `the {string} phase run succeeded` (T-S1)

---

## Given/When/Then — adwMerge Re-Runs the Suites on the Branch Merged With the Base (@post-merge-scenario-rerun)

These phrases prove what adwMerge does before it merges a pull request whose branch does not hold the tip
of the base branch. It merges the base branch in, pushes the result, and re-runs `@regression` and the
issue's own `@adw-<issue>` scenarios on it, and it merges only once both pass. When either fails it parks
the workflow as `human_gated` for the park reason `post_merge_bdd_red`, without merging it or starting a
fix agent, and posts one "ADW Parked" comment that says what was merged in, which file conflicted, what
failed and how to go on. A human's `## Retry` then resumes that park under the same adwId. A branch that
already holds the tip of the base branch, and a repository with no scenarios configured, are merged as
before and re-run nothing. There are two kinds of row:

1. The in-process rows (phase-import) run the real `executeMerge` of the merge orchestrator through the
   production launch boundary, over a throwaway git fixture under `os.tmpdir()`: a bare `origin`, a
   maintainer clone through which every commit on `origin` is made, and the workspace that ADW clones. A
   forge stand-in plays GitHub: its code host knows only the one open pull request and answers each merge
   call as the scenario scripts it, its issue tracker records each comment, and both mirror every merge
   call and every comment as a request to the mock server's request log, in process. The repository's
   run-by-tag command calls a `/bin/sh` stand-in scenario runner, which records each run with the commit
   it ran on and reports the scenarios that the scenario describes.
2. The `@subprocess` row runs the real SDLC orchestrator, the real merge orchestrator and the cron probe
   as child processes through the hermetic subprocess harness (see "Smoke processes"), against the
   `acme/widgets` workspace. The Claude CLI stub's manifest writes the workflow's build, the scenario fix
   and the issue's feature file; a stand-in scenario runner in the workspace fails the issue's scenario on
   a checkout that holds the build and a commit landed on `main`, until the scenario fix agent's fix is in
   it.

Under the `@regression` hooks the git-mock leads `PATH` and turns `push`, `fetch`, `clone`, `pull` and
`ls-remote` into no-ops. W-PM1 is the only step that runs ADW's own git in process, and it takes the
git-mock off `PATH` for the run (`withRealGit` in `test/mocks/test-harness.ts`), so the merge run's
fetches and pushes reach the fixture's `origin`. Every other git call in these steps goes to
`REAL_GIT_PATH`. The `@subprocess` row keeps the git-mock and lands a commit by moving the workspace's
`origin/` ref along with it (`commitOnDefaultBranch`).

Every assertion targets a runtime artefact: the top-level state file `agents/<adwId>/state.json`; the
branches on the fixture's `origin` and the workspace's git objects; the stand-in runner's run log; the
comments the forge stand-in recorded and the requests it mirrored into the mock server's request log; the
requests the mock server recorded from the processes; the agent output files under `logs/<adwId>/`; the
orchestrator's execution log `agents/<adwId>/<orchestrator>/execution.log`; the cron's recorded launches;
and the exit code. No step reads, greps or parses a source file, satisfying the Rot-Detection Rubric.
G-PM13 reads the loaded stub manifest, a test fixture and an input to the system under test, only to
check that it names what the stand-in keys on.

The definitions live in `feature-1101-given.steps.ts` (G-PM1–G-PM10), `feature-1101-when.steps.ts`
(W-PM1), `feature-1101-then.steps.ts` (T-PM1–T-PM4) and `feature-1101-subprocess.steps.ts` (G-PM12,
G-PM13, W-PM4, W-PM5, T-PM14–T-PM16), with their helpers in `feature-1101-world.ts`,
`feature-1101-repo.ts`, `feature-1101-forge.ts`, `feature-1101-standin.ts` and `feature-1101-content.ts`,
and in feature-1100's merge-run helpers `feature-1100-run.ts`, `feature-1100-agent.ts`,
`feature-1100-forge.ts`, `feature-1100-repo.ts` and `feature-1100-world.ts`. The hooks in
`feature-1101-world.ts` are keyed on `@post-merge-scenario-rerun and not @subprocess and not
@dead-orchestrator-takeover`: they reset the workflow the steps share and the World's Claude CLI
stand-in. The `@subprocess` row needs no hook of its own, because the `@regression and (@subprocess or
@webhook)` hooks give it the mock server and the subprocess harness. A scenario that uses these phrases
must carry `@post-merge-scenario-rerun`. An in-process row's adwId must match `rerun1101-<lowercase words>`,
because the steps delete that adwId's `agents/` and `logs/` directories. Issue numbers must be distinct
across the run, because launches, locks and the cron's `processedSpawns` are keyed by issue.

| # | Phrase | Semantics | Pattern | Assertion target |
|---|--------|-----------|---------|-----------------|
| G-PM1 | `the workflow {string} for issue {int} is at {string} with pull request {int} open from the branch {string} into {string}` | Claims the made-up adwId, deleting its `agents/` and `logs/` directories before the scenario and again after it. Builds the throwaway git fixture: a bare `origin` and a maintainer clone on the base branch, and the path the workspace is cloned to by W-PM1. Builds the forge stand-in: its code host knows only that one open pull request and answers each merge call as scripted; its issue tracker records each comment; both mirror every merge call (`PUT …/pulls/N/merge`) and every comment (`POST …/issues/N/comments`) into the mock server's request log; any other port of the stand-in throws, naming the call. Writes the top-level state at the stage, with the issue and the branch | phase-import | input to the system under test (git fixture, top-level state, forge stand-in) |
| G-PM2 | `{string} on origin holds these commits that the branch {string} does not:` | First pushes the branch off the base branch as it is then, unless an earlier step already did; the branch changes the shared constant in `src/shared.ts` and adds a file of its own. Then lands one commit per table row on the base branch through the maintainer clone and pushes it to `origin`: a `conflicts with the branch in` value of `no file` adds `docs/<slug>.md`, and a path changes the line of the shared constant in that file. Records each sha for the stand-in runner. Also used after W-PM2 to move the base branch on once more | phase-import | git artefacts on `origin` (SUT input) |
| G-PM4 | `the {string} agent, if it is run, resolves the conflict in {string} with a merge commit` | Accepts only the agent `/resolve_conflict` and the file `src/shared.ts`. Points `CLAUDE_CODE_PATH` at the Claude CLI stub, which the cleanup restores, and writes the stub's manifest marker into `TARGET_REPOS_DIR`, above every worktree ADW adds. When ADW runs the agent, the stub writes the resolved file and commits everything as `Resolve the conflicts with the base branch (stand-in agent)`, which concludes the merge | phase-import | stub behaviour (scripted conflict agent) |
| G-PM5 | `the repository runs its scenarios by tag with a stand-in that records each run` | Installs the `/bin/sh` scenario runner outside the worktree, under the fixture's root; the run-by-tag command `sh "<stand-in>/run-by-tag.sh" {tag}` calls it. Each run appends `@<tag> <HEAD sha>` to the runner's run log, copies a JUnit report to `ADW_JUNIT_REPORT_PATH` and exits 0 for a passing report and 1 for a failing one. The runner uses the real git | phase-import | stub behaviour (stand-in scenario runner) |
| G-PM6 | `the branch {string} holds these scenarios, which pass on the branch alone and end as follows on the branch merged with {string}:` | Takes `tag`, `scenario` and `result` rows, where the result is `passes` or `fails with "<error>"`. Writes a passing JUnit report for each tag. For a tag with a failing scenario it also writes the report of the table's results and the fix file `fixes/<slug>.txt` that puts the scenario right. The runner reports the table's results only on a checkout that holds every commit landed on the base branch and lacks the fix, and a passing report everywhere else. Commits three things to the branch on `origin`: the `cli` ADW configuration, whose `## Run Scenarios by Tag` in `.adw/commands.md` and `.adw/scenarios.md` names the stand-in; a step-definition file; and `features/orders.feature`. Must come after G-PM5 | phase-import | git artefact + stand-in behaviour |
| G-PM7 | `the commit {string}, which conflicts with the branch in {string}, lands on {string} on origin as adwMerge first asks GitHub to merge pull request {int}` | Pushes the branch first if no earlier step has. Arms the forge stand-in to land the commit on the base branch on `origin`, changing the line of the shared constant in the file, at its first merge call and before GitHub answers, and to record the sha for the stand-in runner | phase-import | git artefact on `origin` (SUT input) |
| G-PM10 | `GitHub refuses the first call to merge pull request {int} with {string} and merges it when asked again` | Scripts the forge stand-in to answer the first merge call as refused with the error and each later one, up to ten, as merged. Fails unless the pull request is the workflow's | phase-import | forge stand-in behaviour (SUT input) |
| G-PM12 | `the target repository's workspace runs its scenarios by tag with a stand-in that records each run` | Installs G-PM5's runner under the subprocess harness's root. Through `commitOnDefaultBranch`, commits to the workspace's default branch the fenced `## Run Scenarios by Tag` blocks of `.adw/commands.md` and `.adw/scenarios.md` naming it, and a step-definition file. Fails without the subprocess harness, for the reason W1 does | subprocess | git artefact in the workspace (SUT input) |
| G-PM13 | `the stand-in fails the scenario {string} with the error {string} on any checkout that holds both the workflow's build and the commit {string} from {string}, until the scenario fix agent's fix is in it` | Accepts only `main`. Checks that the loaded stub manifest names `src/orders.ts`, the fix file, the scenario and `@adw-<seeded issue>`: the manifest is a test fixture and an input to the system under test. Describes to the stand-in runner a passing `@regression` scenario `Orders are accepted` and the issue's scenario, which fails on a checkout that holds `src/orders.ts` and the landed commit until the fix is in it. Commits `features/orders.feature` with the `@regression` scenario to the workspace's default branch | subprocess | stand-in behaviour (SUT input) |
| W-PM1 | `adwMerge runs for the workflow {string}` | Records the branch's tip on `origin`, from which the comment's commit list is counted. Clones the workspace from `origin` unless an earlier run has. Builds the production launch boundary over it with the forge stand-in's providers. Runs the real `executeMerge` with the production `buildDefaultDeps`; only the dependency that calls the merge loop is replaced, so that the loop gets the stand-in code host and a wait that records and returns at once. ADW's git calls, its worktree and its state file are the real ones, and the run takes the git-mock off `PATH` (`withRealGit`). Times out at 180 s | phase-import | git artefacts + state file + recorded requests |
| W-PM4 | `the commit {string} lands on {string} in the target repository's workspace` | Accepts only `main`. Commits `docs/<slug>.md` to the workspace's default branch through `commitOnDefaultBranch`, which moves `refs/remotes/origin/main` along with it because the git-mock turns `fetch` into a no-op, and records the sha for the stand-in runner | subprocess | git artefact in the workspace |
| W-PM5 | `a human comments {string} on issue {int} in the mock issue tracker` | Appends a comment by the user `a-human` to the issue in the mock server's state, which the `gh` shadow serves the cron | mock-query | mock server state (SUT input) |
| T-PM1 | `the state file for adwId {string} records the park reason {string}` | Reads `parkReason` from the top-level state `agents/<adwId>/state.json` and asserts it equals the reason | phase-import | state file artefact |
| T-PM2 | `the branch {string} on origin holds the tip of {string}` | On `origin`, asserts that `git rev-list` of the branch contains the sha `git rev-parse` prints for the base branch. Fails unless the step names the workflow's own branches | phase-import | git artefact (branch on `origin`) |
| T-PM4 | `the scenario runner ran {string} and {string} twice each, the second time on the commit that the branch {string} holds on origin` | As T-PM3, with each tag run exactly twice | phase-import | stand-in run log + git artefact |
| T-PM14 | `the mock GitHub API recorded exactly {int} PR creation for issue {int}` | Counts the recorded `POST` requests to a `/pulls` URL whose body names the issue, and asserts the count equals the expected one | mock-query | recorded requests |
| T-PM15 | `the scenario fix agent was started once` | For the one adwId the harness claimed: the SDLC orchestrator's `agents/<adwId>/<orchestrator>/execution.log` has exactly one `Resolving failed scenario:` line, and `logs/<adwId>/` holds exactly one `resolve-e2e-<tag>.jsonl` | subprocess | log stream + agent output artefacts |
| T-PM16 | `the stand-in last ran the scenarios on a checkout that holds the workflow's build, the commit {string} from {string} and the scenario fix agent's fix` | Accepts only `main`. Takes the last run of each tag in the stand-in runner's run log and asserts that its commit holds `src/orders.ts` and the fix file (`git cat-file -e`) and descends from the commit that W-PM4 landed (`git merge-base --is-ancestor`) | subprocess | stand-in run log + git artefacts |

This section also reuses already-registered phrases, so they need no new rows:

- `the ADW codebase is checked out` (G18)
- `the claude-cli-stub is loaded with manifest {string}` (G3)
- `an issue {int} exists in the mock issue tracker` (G4)
- `the {string} orchestrator is invoked with adwId {string} and issue {int}` (W1)
- `the cron probe runs once` (W10)
- `the state file for adwId {string} records workflowStage {string}` (T1)
- `the mock GitHub API recorded a comment containing the text {string}` (T3)
- `the orchestrator subprocess exited {int}` (T5)
- `the mock harness recorded zero PR-merge calls` (T7)
- `the mock GitHub API recorded a merge of PR {int}` (T-SP1)
- `the mock GitHub API recorded exactly {int} comment(s) on issue {int} containing the text {string}` (T-PL1)

---

## Given/When/Then — Stale Merge Refusals, Conflict Resolution and the Merge-Blocked Comment (@stale-merge-retry)

These phrases drive adwMerge's merge loop, the auto-merge path that asks GitHub to merge a workflow's
pull request. The in-process rows (phase-import pattern) call the real `executeMerge` over the
production launch boundary (`buildLaunchBoundary`), whose real `GitContext` works in a workspace cloned
from a bare `origin` the steps build under `os.tmpdir()`, so ADW's worktree, its fetches, merges and
pushes and its top-level state file are the real ones. Only the forge is a stand-in: a code host and an
issue tracker that implement just what a merge run calls and throw, naming the call, on anything else.
It answers each merge call as the scenario scripted it and records, in order, every merge call, every
wait ADW hands the merge loop's injected wait, which returns at once so that no scenario sleeps, and
every comment. The `/resolve_conflict` agent is the Claude CLI stub, started as ADW starts the real
agent, in the worktree, with the merge from the base branch begun; a manifest marker above every
worktree programs it. Under the `@regression` hooks `PATH` leads with the git mock, which answers
`fetch` and `push` without reaching `origin`, so W-MR1 puts a `git` that runs the real binary
(`REAL_GIT_PATH`) ahead of it for the length of the run. The `@subprocess` row runs the merge
orchestrator as a child process through the hermetic subprocess harness ("Smoke processes" above) and
reads the `merge.log` the process wrote.

Every assertion targets a runtime artefact: the top-level state file; the merge calls, waits and
comments the stand-in forge recorded; the `resolve-conflict-<ms>.jsonl` output each run of the agent
leaves in `logs/<adwId>/`; the branches and history of the bare `origin`; and, for the `@subprocess`
row, the exit code, the requests the mock GitHub API recorded, the process's output and its merge log.
No step reads, greps or parses a source file, satisfying the Rot-Detection Rubric. The definitions live
in `features/regression/step_definitions/feature-1100-*.ts`. The in-process rows' `Before`/`After`
hooks, in `feature-1100-world.ts`, are keyed on `@stale-merge-retry and not @subprocess` and reset the
module-scoped workflow G-MR1 names, so a scenario that reuses these phrases must carry
`@stale-merge-retry`. The `@subprocess` row needs no hook of its own: the
`@regression and (@subprocess or @webhook)` hooks give it the mock server and the subprocess harness.

| # | Phrase | Semantics | Pattern | Assertion target |
|---|--------|-----------|---------|-----------------|
| G-MR1 | `the workflow {string} for issue {int} is awaiting the merge of pull request {int} from the branch {string} into {string}` | Claims the adwId, which must be one made up for these scenarios (`merge1100-` followed by lowercase words), removing its `agents/` and `logs/` directories now and again at cleanup. Builds under `os.tmpdir()` a bare `origin` holding the base branch with two commits (`src/shared.ts` and `README.md`), a maintainer clone through which every later commit on `origin` is made, and the target-repos directory the workspace is later cloned into, all removed at cleanup. Creates the stand-in forge with pull request N open from the head branch into the base branch, approved and unlabelled, and writes the adwId's top-level state at stage `awaiting_merge` with the issue and the head branch | phase-import | state file artefact + git artefact (bare `origin`) + stand-in forge (SUT input) |
| G-MR3 | `the branch {string} conflicts with {string} on origin` | Pushes the head branch as G-MR2 does, then moves the base branch on with a commit that changes the same line of `src/shared.ts` another way, so merging the two conflicts | phase-import | git artefact (bare `origin`) |
| G-MR5 | `the {string} agent resolves the conflicts with a merge commit` | Points `CLAUDE_CODE_PATH` at the Claude CLI stub, restored at cleanup, and writes the stub's manifest marker (`.adw-stub-manifest.json`) into the target-repos directory, above every worktree ADW adds: the stub answers with the build agent's payload, writes the resolved `src/shared.ts` and commits everything under the subject `Resolve the conflicts with the base branch (stand-in agent)`, which concludes the merge ADW began. Only `/resolve_conflict` is accepted, since a merge starts no other agent | phase-import | stub behaviour (SUT input) |
| G-MR7 | `GitHub answers the calls to merge pull request {int} in this order:` | Scripts the stand-in code host's answer to each merge call from the table's `merge call` and `GitHub answers` columns: `merged` merges the pull request, and any other text refuses the call with that text as its error. The calls must be numbered from 1 without a gap, and a call beyond the last scripted one fails the run | phase-import | stand-in forge (SUT input) |
| W-MR1 | `the merge orchestrator runs the workflow {string}` | Clones the workspace from `origin` into the target-repos directory, unless an earlier run of the workflow did, then calls the real `executeMerge` in-process for the workflow's issue and adwId, over the production launch boundary built for `acme/widgets` with the bare `origin` as its clone URL and the stand-in forge as its providers. The merge loop is the production `mergeWithConflictResolution` with the stand-in's code host and its recording wait. For the length of the run a `git` that runs `REAL_GIT_PATH` leads `PATH`, ahead of the `@regression` git mock, so ADW's fetches and pushes reach `origin`; outside those hooks `REAL_GIT_PATH` is unset and `PATH` is left alone. Fails unless the adwId is G-MR1's; times out after 180 s | phase-import | state file + git artefacts + stand-in forge records |
| T-MR1 | `GitHub was asked {int} times to merge pull request {int}` | Counts the merge calls for pull request N in the stand-in forge's ordered record and asserts the count; fails giving the count | phase-import | stand-in forge (recorded merge calls) |
| T-MR3 | `ADW waited before the later merge calls of pull request {int} as follows:` | Attributes each wait in the stand-in forge's ordered record to the merge call that follows it (a wait after the last call counts for a call that never came) and asserts the waits are exactly the table's rows, its `merge call` column against its `wait before it` column written as `<n> seconds`; fails listing every wait ADW made. Fails unless N is G-MR1's pull request | phase-import | stand-in forge (recorded waits and merge calls) |
| T-MR5 | `the {string} agent ran once` | As T-MR4, asserting exactly one | phase-import | agent output artefacts (`logs/<adwId>/`) |
| T-MR6 | `the branch {string} on origin holds the merge commit the {string} agent made` | Reads the branch's tip in the bare `origin` (`git log -1 --format=%H%n%P%n%s <branch>`) and asserts it has two parents and the stub's subject `Resolve the conflicts with the base branch (stand-in agent)`: ADW pushed the agent's merge commit | phase-import | git artefact (bare `origin`) |
| T-MR16 | `the merge log {string} holds every line the orchestrator subprocess printed about PR #{int}` | Takes every line of the last process's output (`World.lastOutput`, colour codes stripped) that names `PR #N`, failing with the output's last 40 lines when there is none, and asserts each is a whole line of the log at the path, relative to the checkout the process ran in; fails listing the missing lines, or naming the log when the process left none. The log is what the process wrote, an artefact | subprocess | log artefact (`logs/<adwId>/merge.log`) + log stream |
| T-MR17 | `the merge log {string} holds a timestamped {string} line for PR #{int}` | Asserts the log at the path holds a line with an ISO-8601 timestamp in square brackets, then the text, then `PR #N`; fails quoting the log | subprocess | log artefact (`logs/<adwId>/merge.log`) |

This section also reuses seven already-registered phrases, so they need no new row: `the ADW codebase
is checked out` (G18, Background), `the state file for adwId {string} records workflowStage {string}`
(T1), `an issue {int} exists in the mock issue tracker` (G4), `a workflow for adwId {string} is awaiting
merge of PR {int} from branch {string}` (G-SP1), `the {string} orchestrator is invoked with adwId
{string} and issue {int}` (W1), `the orchestrator subprocess exited {int}` (T5) and `the mock GitHub API
recorded a merge of PR {int}` (T-SP1).

---

## Given/When/Then — The Cron's Promotion Proposal and Its Decision Pass (@promotion-proposal-opt-out, @promotion-decision-once)

These phrases pin how the cron files its weekly Promotion Proposal and how its decision pass acts on a
proposal the owner decided. The rows extend the subprocess pattern ("Smoke processes" above): the real
`adws/triggers/trigger_cron.ts --target-repo acme/widgets` runs as a child process through the hermetic
subprocess harness for one tick, with only the cadence a When names due (`PROMOTION_PROPOSAL_INTERVAL_CYCLES`
or `PROMOTION_DECISION_INTERVAL_CYCLES`, at 1) and every other cadence out of reach (1000000), and is
stopped once that tick has polled. The target repository is the `acme/widgets` workspace, whose `.adw/`
scenario configuration and Per-Issue Scenarios the Givens commit on `main`, with `origin/main` following
it. The cron runs with `ADW_GH_LAND_PATH`
on the workspace, so the `gh` shadow lands each pull request the cron merges on the workspace's default
branch, as GitHub's merge reaches the remote. The promotion analysis agent is the Claude CLI stub,
programmed by a marker manifest in the harness's `TARGET_REPOS_DIR`, above every worktree the cron
creates. The mock forge keeps no issue the shadow filed, so a When that runs the cron again first puts
the issue the earlier run filed back on it, open and with the labels it was given. Every assertion
targets a runtime artefact: the forge writes the `gh` shadow recorded on the mock server, across every
cron run of the scenario, the target repository's default branch, the cron's output and the launch
recorder. No step reads, greps or parses a source file, satisfying the Rot-Detection Rubric. The
definitions live in `features/regression/step_definitions/`: `feature-1145.steps.ts` (G-NP1–3, W-NP1,
W-NP2, T-NP1, T-NP2) and `feature-1146.steps.ts` (G-NP4, W-NP3, W-NP4, T-NP3–7), over the helpers
`feature-1142-cron.ts` (the cron run and its forge writes), `feature-1142-target.ts` (the target
repository), `feature-1145-proposal.ts` (Nominations, the analysis agent and the filed proposal),
`feature-1146-decision.ts` (the decided proposal, the implementation issue and the decline pull request)
and `feature-1173-webhook.ts` (the webhook server's outputs the implementation issue's number is also
read from). The `@regression` and `@regression and (@subprocess or @webhook)` hooks give the rows the
mock server and the subprocess harness, so a scenario that uses these phrases carries `@subprocess`;
the files have no hooks of their own, and their state is held per World.

| # | Phrase | Semantics | Pattern | Assertion target |
|---|--------|-----------|---------|-----------------|
| G-NP1 | `the target repository's scenario configuration names the BDD framework {string}, the per-issue scenario directory {string} and the step definition directory {string}` | Lays out the `acme/widgets` workspace and commits on `main` a CommonJS `package.json`, a `.adw/commands.md` that sets every command to `N/A` but `## Run Scenarios by Tag`, and a `.adw/scenarios.md` naming the scenario directory (the per-issue directory's parent), the per-issue scenario directory, the BDD framework and the step definition directory. For `cucumber-js` it also commits a `cucumber.json` loading the per-issue and `features/regression` features and the `.js` step files of the step definition directory and of the per-issue directory's `step_definitions`, and the run-by-tag command runs the checkout's own cucumber-js by absolute path, with `NODE_PATH` on the checkout's `node_modules` and `NODE_OPTIONS` cleared. Every other target Given fails unless this one ran first | subprocess | target repository's default branch (SUT input) |
| G-NP2 | `the target repository holds the Per-Issue Scenario {string} of issue {int}, whose pull request merged {int} days ago, with the nominated scenario {string}` | Fails unless the path lies in the per-issue scenario directory and is `feature-<issue>.feature`. Commits it on `main` as a feature tagged `@adw-<issue>` holding one scenario of that name, whose own tag line carries `@adw-<issue> @nominated`. Seeds on the mock server pull request 1000000 + the issue, from `feature-issue-<issue>` into `main`, closing the issue, `MERGED` that many days ago. Records the Nomination, as merged, on the World for G-NP3 and G-NP4 | subprocess | target repository's default branch + mock server state (SUT input) |
| G-NP3 | `the promotion analysis agent writes for each candidate why it qualifies and how it fits the existing Regression Suite, including overlap with scenarios already there` | Builds, for each Nomination recorded so far whose pull request merged, in issue order, a short canned analysis (why it qualifies, how it fits, one overlapping regression scenario) and writes it as the text the Claude CLI stub answers `/promote_regression_vocabulary` with, through the `.adw-stub-manifest.json` marker in the harness's `TARGET_REPOS_DIR`; the stub answers every other command with an error. Fails when the answer is longer than the stub's 500 characters, and without the subprocess harness | subprocess | Claude CLI stub manifest (SUT input) |
| G-NP4 | `the owner closed as completed the Promotion Proposal offering those {word} scenarios, with {string} ticked` | Reads `one`, `two` or `three` as the number of offered scenarios, failing for any other word, and fails unless the target repository holds exactly that many recorded Nominations, one of them the ticked scenario. Seeds on the mock forge, as its only issue, the Promotion Proposal `buildPromotionProposal` builds for every recorded Nomination, filed 5 days ago and labelled as the weekly pass labels one, with the ticked scenario's checkbox ticked, closed with `state_reason` `completed`. Keeps the proposal's number for T-NP7 | subprocess | mock server state (SUT input) |
| W-NP1 | `the cron runs with its weekly Promotion Proposal pass due` | Empties the mock issue queue, then runs the cron for one tick with only `PROMOTION_PROPOSAL_INTERVAL_CYCLES` due (180 s step timeout, the cron bounded at 150 s). Fails, without running it, when the checkout holds a `paused_auth` workflow; fails when the run ends before the tick has polled, and unless the output holds `promotionProposalPass:` | subprocess | cron process output + recorded requests |
| W-NP2 | `the cron polls again while the proposal its first run filed is still open and older than the cron's grace period` | Takes the one Promotion Proposal T-NP1 reads, puts it back on the mock forge open, with the labels the cron gave it, filed twice the cron's grace period (`GRACE_PERIOD_MS`) ago, then runs the cron again for one tick with no pass due. Fails unless the cron's `POLL:` line names the proposal's number, so the poll found it | subprocess | mock server state (SUT input) + cron process output |
| W-NP3 | `the cron runs with its Promotion Proposal decision pass due` | Runs the cron for one tick with only `PROMOTION_DECISION_INTERVAL_CYCLES` due, leaving the mock forge's issues as G-NP4 left them (180 s step timeout). Fails as W-NP1 does, and unless the output holds `promotionDecisionPass:` | subprocess | cron process output + recorded requests |
| W-NP4 | `the cron is restarted and runs again with its Promotion Proposal decision pass due` | Takes the one implementation issue T-NP3 reads and puts it back on the mock forge, open and with the labels the shadow gave it (the mock keeps no issue the shadow filed), then runs a fresh cron process with the decision pass due, as W-NP3 | subprocess | mock server state (SUT input) + cron process output + recorded requests |
| T-NP1 | `the cron filed exactly one Promotion Proposal in the target repository` | Asserts the forge writes hold exactly one issue filed in `acme/widgets` (`POST /repos/acme/widgets/issues`) titled `Promotion Proposal …`, and that the cron's outputs hold exactly one `filed Promotion Proposal #N` line, which gives the proposal its number (the shadow numbers an issue as it files it, the mock does not) | subprocess | recorded requests + cron process output |
| T-NP2 | `that proposal carries the label {string} and the Promotion Proposal label` | Takes T-NP1's proposal and asserts the labels the shadow added to it (`POST …/issues/<N>/labels`) include the named label and `promotion-proposal`, listing its labels otherwise | subprocess | recorded requests |
| T-NP3 | `the cron filed exactly one implementation issue in the target repository` | Asserts the forge writes hold exactly one issue filed in `acme/widgets` titled `chore: promote …`, and that the outputs of the scenario's cron (or webhook server) runs hold exactly one `filed implementation issue #N for Promotion Proposal #M` line, which gives the issue its number | subprocess | recorded requests + cron process output |
| T-NP4 | `that implementation issue names the scenario {string} of issue {int}` | Takes T-NP3's issue and asserts the candidates `implementationIssueCandidates` reads from it include that issue's scenario, and that its body names the scenario in backticks | subprocess | recorded requests |
| T-NP5 | `the cron opened exactly one sweep pull request in the target repository` | Asserts the forge writes hold exactly one pull request opened in `acme/widgets` (`POST /repos/acme/widgets/pulls`) across every cron run of the scenario, and that it came from the `chore/nomination-decline` branch | subprocess | recorded requests |
| T-NP6 | `the cron's merged sweep pull request replaced {string} with {string} on the scenario {string} of issue {int}` | Asserts the cron opened and merged (`PUT …/pulls/<N>/merge`) at least one pull request from `chore/nomination-decline`. Reads the issue's Per-Issue Scenario as the target repository's `main` holds it (`git show main:<path>`), asserts the tag line right above the scenario's `Scenario:` line carries the replacement and not the replaced tag, and that the last commit on `main` touching the file has a subject starting `chore: decline `. The file is what the merged pull request landed, an artefact, not a source file | subprocess | recorded requests + git artefact (target repository's default branch) |
| T-NP7 | `the cron commented on that Promotion Proposal exactly once` | Counts every comment posted on the proposal G-NP4 seeded (`POST …/issues/<N>/comments`) across all the scenario's cron runs, asserts there is exactly one, and that it holds the hidden decision marker (`<!-- adw-proposal-decision:`), showing every comment and the last output otherwise | subprocess | recorded requests |

This section also reuses already-registered phrases, so they need no new rows: `the ADW codebase is
checked out` (G18, Background) and `the cron launched no orchestrator` (T-SP3), which the launch
recorder answers across every cron run of the scenario.

---

## Given/When/Then — The Webhook's Regression Suite Audit Decision (@audit-decision-webhook)

These phrases pin how the webhook server acts on a Regression Suite audit the owner closed as completed:
it files the removal chore for the scenarios left unticked as soon as it receives the audit's
`issues.closed` delivery, and the cron's audit decision pass, run right after it, files no second one. The
rows extend the subprocess pattern ("Smoke processes" above): the real `adws/triggers/trigger_webhook.ts`
runs as a child process through the hermetic subprocess harness, with `GH_HOST` and `GITHUB_API_URL` on the
mock server, a random `PORT` and an empty `GITHUB_WEBHOOK_SECRET`. It receives one unsigned `issues`
delivery with the action `closed`, on the port it logs, and is stopped once it has logged the end of the
closed-issue cleanup and of every decision pass it started. After it, the real `trigger_cron.ts
--target-repo acme/widgets` runs for one tick with `PROMOTION_DECISION_INTERVAL_CYCLES` due, which paces
the audit decision pass too. The target repository is the `acme/widgets` workspace G-NP1 lays out, whose
`.adw/scenarios.md` and Regression Suite the Givens commit on `main`. Every assertion targets a runtime
artefact: the forge writes the `gh` shadow recorded on the mock server, and the output of the webhook
server and of the cron. No step reads, greps or parses a source file, satisfying the Rot-Detection Rubric.
The definitions live in `features/regression/step_definitions/feature-1173.steps.ts`, over the helpers
`feature-1147-suite.ts` (the Regression Suite in the target repository's configuration),
`feature-1147-decision.ts` (the decided audit and the removal issue), `feature-1173-webhook.ts` (the
webhook server run) and `feature-1142-cron.ts` (the cron run and its forge writes). The `@regression` and
`@regression and (@subprocess or @webhook)` hooks give the rows the mock server and the subprocess
harness, so a scenario that uses these phrases carries `@subprocess`; the file has no hooks of its own,
and the helpers hold their state per World.

| # | Phrase | Semantics | Pattern | Assertion target |
|---|--------|-----------|---------|-----------------|
| G-RA1 | `the target repository's scenario configuration names the regression scenario directory {string} and the Vocabulary Registry {string}` | Appends `## Regression Scenario Directory` (the directory with one trailing slash) and `## Vocabulary Registry` to the `.adw/scenarios.md` G-NP1 committed, commits it on `main`, and records the Regression Suite's directory on the World. G-NP1 must run first | subprocess | target repository's default branch (SUT input) |
| G-RA2 | `the target repository's Regression Suite holds the scenario {string} in {string}` | Fails unless the path lies in the directory G-RA1 named. Commits on `main` that feature file tagged `@regression`, holding every scenario recorded for it so far, each with the one step `Given the tool is run` | subprocess | target repository's default branch (SUT input) |
| G-RA3 | `the owner closed as completed the audit issue the Regression Suite audit command filed for the target repository, with {string} ticked and {string} unticked` | Fails unless G-RA2 recorded both scenarios. Seeds on the mock forge, as its only issue, the audit `buildRegressionAudit` builds for them (keep for the ticked scenario, remove for the unticked one, on one page), filed 1 day ago with the labels the command gives it, then closes it with `state_reason` `completed`. Keeps the audit's number for W-RA1 and T-RA1 | subprocess | mock server state (SUT input) |
| W-RA1 | `the webhook server receives the issues.closed delivery of that audit issue, labelled {string}, from the target repository` | Runs the webhook server (bounded at 120 s, 150 s step timeout) and posts the unsigned `closed` delivery of G-RA3's audit, carrying that label and naming `acme/widgets`, to the port it logs. Fails unless the server answers `{"status":"processing","issue":N}`, when the server exits before it has handled the issue, and when it logs `Webhook event handler failed`. Keeps the server's output | subprocess | webhook server output + recorded requests |
| T-RA1 | `the webhook filed exactly one chore issue for the audit in the target repository, naming the regression scenario {string} for removal` | Asserts the forge writes hold exactly one issue that is not the audit, filed in `acme/widgets` (`POST /repos/acme/widgets/issues`) and titled `chore: remove …`; that the outputs of the scenario's webhook and cron runs hold exactly one `regressionAuditDecisionPass: filed audit removal issue #N for Regression Suite audit #M` line, M being G-RA3's audit, which gives the issue its number (the shadow numbers an issue as it files it, the mock does not); that the latest webhook output names `filed audit removal issue #N`; that the labels the shadow added (`POST …/issues/<N>/labels`) include `adw:chore`; that the body holds the line `Removes: Regression Suite audit #M`; and that its `## Scenarios to remove` lists the scenario under its feature file | subprocess | recorded requests + webhook server output |
| W-RA2 | `the cron runs with its Regression Suite audit decision pass due` | Takes the removal issue T-RA1 reads and puts it back on the mock forge, open and with the labels the shadow gave it (the mock keeps no issue the shadow filed), beside the audit G-RA3 seeded. Then runs the cron for one tick with only `PROMOTION_DECISION_INTERVAL_CYCLES` due (180 s step timeout). Fails as W-NP1 does, and unless the output holds `regressionAuditDecisionPass:` | subprocess | mock server state (SUT input) + cron process output |
| T-RA2 | `exactly one chore issue for the audit has been filed in the target repository, the one the webhook filed` | Asserts T-RA1's count still holds across every run of the scenario, that the latest webhook output names that issue's `filed audit removal issue #N`, and that the latest cron output holds no `filed audit removal issue` line and does hold `regressionAuditDecisionPass: no Regression Suite audit awaits a decision` | subprocess | recorded requests + webhook server and cron process output |

This section also reuses already-registered phrases, so they need no new rows: `the ADW codebase is
checked out` (G18, Background) and G-NP1, which lays out the `acme/widgets` workspace the Givens above
extend.
