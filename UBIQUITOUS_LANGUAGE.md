# Ubiquitous Language

## Workflow orchestration

| Term | Definition | Aliases to avoid |
|------|-----------|-----------------|
| **Workflow** | A complete execution pipeline that processes a single Issue from classification through documentation | Pipeline, flow, job |
| **Orchestrator** | A TypeScript entry point (`adws/adw*.tsx`) that composes and sequences Phases into a Workflow | Runner, controller, coordinator |
| **ADW ID** | An 8-character unique identifier assigned to a single Workflow execution, used for state tracking, branching, and cost attribution | Session ID, run ID, workflow ID |
| **Phase** | A discrete, high-level operation within a Workflow (e.g., Plan, Build, Test, Review, Document) | Step, stage |
| **Stage** | A granular progress checkpoint within a Workflow, tracked in state files for recovery; follows `{phase}_{action}` naming (e.g., `plan_created`, `build_running`, `test_passed`, `review_passed`) | Status, step, phase |
| **Phase Runner** | The infrastructure that executes Phases with error handling, cost accumulation, and parallel execution support | Executor, dispatcher |

## Issue lifecycle

| Term | Definition | Aliases to avoid |
|------|-----------|-----------------|
| **Issue** | A unit of work to be processed, regardless of platform (GitHub Issue, Jira issue, GitLab issue) | Work item, ticket, task, card |
| **Issue Type** | The classification of an Issue as one of `/feature`, `/bug`, `/chore`, or `/pr_review`, determining which Orchestrator handles it | Category, kind, label |
| **Classification** (updated) | The process of deciding whether an Issue is work for ADW and, if it is, its Issue Type. A label on the Issue decides when there is one; otherwise an AI reading of the Issue does. Its outcome is either an Issue Type or an Opt-Out | Triage, routing |
| **Opt-Out** (new) | The state of an Issue that ADW does not work, shown by the `adw:none` label. A human sets it, or Classification does when the Issue says it is not to be worked or is a PRD Issue. It is not an Issue Type | None type, ignore, skip |
| **ADW Command** | An explicit slash command (e.g., `/adw_sdlc`, `/adw_plan_build`) embedded in an Issue that overrides Issue Type routing to select a specific Orchestrator | Override command, explicit command |
| **HITL** | A GitHub label (`hitl`) applied to an Issue to gate auto-merge. The merge gate evaluates `(no hitl on issue) OR (PR is approved)` on every cron tick. When `hitl` is present and the PR is not approved, the orchestrator defers the merge with no state write. When the PR is approved (server-computed `reviewDecision === 'APPROVED'`, or per-reviewer aggregation when no branch protection), the merge proceeds regardless of the label. The label is checked in real time via a fresh API call, not cached from Workflow start. | human-review, manual-merge, hold |
| **PRD Issue** (new) | An opted-out Issue whose body is a PRD. It is the only place a PRD lives | Parent issue, PRD ticket, epic, PRD file |
| **Parent PRD** (new) | The PRD Issue an Issue was sliced from, named by the Issue itself. An Issue has at most one | Parent issue, sub-issue link |

## Agents

| Term | Definition | Aliases to avoid |
|------|-----------|-----------------|
| **Agent** | A Claude Code CLI subprocess that executes a specific task within a Phase (e.g., Plan Agent, Build Agent, Review Agent) | Worker, process, bot |
| **Agent State** | A JSON file (`agents/{adwId}/{agentName}/state.json`) tracking an Agent's execution status, output, and metadata | Agent log, agent record |
| **Agent Result** | The return value from an Agent execution, containing success status, output text, cost data, and error flags | Agent response, agent output |

## Planning and building

| Term | Definition | Aliases to avoid |
|------|-----------|-----------------|
| **Plan** | A structured implementation specification generated from an Issue, committed as `{adwId}_plan_spec.md` | Spec, design doc, blueprint |
| **Build** | The Phase where code changes are implemented based on a Plan; the `/implement` or `/implement-tdd` command executes within it | Implementation phase, development phase, coding phase |
| **TDD Mode** | An automatic Build variant activated when BDD Scenarios tagged with the Issue's number exist, using `/implement-tdd` with a red-green loop and no refactor step | Test-first mode |
| **Patch** | A targeted code fix applied by the Patch Agent to resolve Blockers found during Review | Hotfix, quick fix |
| **Behavioural Equivalence Step** | A Plan step, required when an Issue ports, rewrites, migrates, re-bundles or restructures existing code whose behaviour must stay the same, that runs the old and new implementations on the same inputs and diffs what they produce; the command that runs the comparison is one of the Plan's validation commands | Fuzz run, parity check |

## Testing and quality

| Term | Definition | Aliases to avoid |
|------|-----------|-----------------|
| **Scenario** | A BDD test written in Gherkin syntax (`.feature` file), tagged with `@adw-{issueNumber}` to link it to an Issue | Test case, spec, acceptance test |
| **Step Definition** | The executable implementation of a Gherkin step (Given/When/Then). The Build Agent writes them in TDD Mode; there is no separate step-definition Agent, and a step left undefined fails the scenario test phase | Step implementation, glue code |
| **Real Boundary** | A surface through which the target's behaviour is observed from outside its own process: its real runtime, a real browser, the built artifact or a real command-line invocation. Each target keeps a list of its Real Boundaries, which changes as the target does, and every Scenario names the one it drives. A Scenario may only prove behaviour observable through a Real Boundary; behaviour provable inside the test process belongs to unit tests alone | Integration point, seam |
| **Per-Issue Scenario** | A Scenario written as acceptance evidence for one Issue. Its job ends when the Issue merges; unless it is Promoted it is deleted by the Per-Issue Sweep. An Issue with no behaviour at a Real Boundary has none | Issue scenario, feature scenario |
| **Regression Suite** | The small, curated set of Scenarios that run on every workflow. Each guards a behaviour whose breakage would be expensive and that no other Regression Suite Scenario already guards | Regression tests, regression pack |
| **Promotion** | Moving a single Per-Issue Scenario into the Regression Suite after a human approved its Promotion Proposal. It is the exception: the Scenario must earn it, and existing and passing is no argument | Graduation, auto-promotion |
| **Nomination** | The Scenario Agent's claim that a Per-Issue Scenario it wrote guards a behaviour whose breakage would be expensive and that the Regression Suite does not yet guard. At most one per Issue; none is the default | Promotion candidate, suggestion |
| **Promotion Proposal** | An Issue, not worked by ADW, that gathers a repository's open Nominations and argues for each why it qualifies and how it fits the existing Regression Suite. A human decides it; an unanswered one counts as declined | Promotion issue, promotion request |
| **Regression Suite Audit** (new) | An Issue, not worked by ADW, listing every Regression Suite Scenario with a keep-or-remove recommendation; the human unticks the Scenarios to remove and closes it as completed. It never expires | Suite review, regression cleanup issue |
| **Decision Pass** (new) | The run that acts once on each Promotion Proposal or Regression Suite Audit a human has decided, filing the follow-up chore Issue and leaving a decision record. The `issues.closed` webhook starts it at once; the cron reruns it as the safety net, and a per-repository lock keeps the two from both acting | Decision sweep, close handler |
| **Per-Issue Sweep** | The periodic removal of Per-Issue Scenarios whose Issue has merged, together with the Step Definitions no remaining Scenario uses | Cleanup, scenario sweep |
| **Scenario Proof** | The proof document the scenario test phase writes from the `@regression` and `@adw-{issueNumber}` runs, which the Review Agent reads | Scenario run, BDD proof |
| **Plan Validation** | A multi-round process comparing Plan behaviors against Scenario coverage, using Validation and Resolution Agents to reconcile mismatches. No Orchestrator runs it any longer: every Orchestrator with a Scenario Phase runs Alignment instead (ADR-0024). The term stays defined so that older documents remain readable | Plan check, plan verification |
| **Alignment** | A single-pass reconciliation of Plan and Scenarios that flags unresolvable conflicts as warnings rather than halting | Sync, reconciliation, validation (when single-pass is meant) |
| **Review** | A Phase where the Review Agent judges the change against the issue and its evidence, running nothing | Code review, inspection |
| **Blocker** | A Review finding severe enough to prevent merging; triggers the Patch Agent for auto-resolution | Critical issue, showstopper |
| **Tech Debt** | A Review finding logged for future attention but not blocking merge | Warning, non-critical issue |

## Version control

| Term | Definition | Aliases to avoid |
|------|-----------|-----------------|
| **Worktree** | An isolated git workspace (`.worktrees/{branchName}/`) created for a single Issue to enable concurrent processing | Workspace, sandbox, checkout |
| **Branch** | A git branch following the convention `{prefix}-issue-{issueNumber}-{slug}`, where prefix derives from Issue Type | Feature branch |
| **Pull Request** | A request to merge a Branch into the default branch, regardless of platform (GitHub PR, GitLab MR, Bitbucket PR) | Merge request, MR |

## Cost tracking

| Term | Definition | Aliases to avoid |
|------|-----------|-----------------|
| **Token Usage** | A breakdown of tokens consumed by type: `input`, `output`, `cache_read`, `cache_write` | Token count, consumption |
| **Model Usage** | Token Usage grouped by model identifier (e.g., `claude-opus-4-5`, `claude-sonnet-4`) | Model breakdown |
| **Phase Cost Record** | A per-model, per-Phase record of token consumption, computed cost, duration, retry count, and context reset count | Cost entry, billing record |
| **Cost Divergence** | A significant discrepancy between locally computed cost and CLI-reported cost, flagged when exceeding a threshold | Cost mismatch |

## Git context and repo authority

| Term | Definition | Aliases to avoid |
|------|-----------|-----------------|
| **GitContext** | The single deep module (`@paysdoc/devplatform/git`) that is the sole authority for all git and `gh` I/O; constructed once at each process's Launch Boundary from a mandatory identity (`owner`, `repo`, `selfHost`, token, `GitIdentity`); resolves Base Path in its constructor and injects auth per spawned-command environment (new) | git context, repo context (when meaning this specific class) |
| **GitIdentity** | The author and committer name/email fields injected into every git command's environment by a `GitContext`; never resolved lazily at command time (new) | git author, committer identity |
| **Base Path** | The absolute filesystem root under which a `GitContext` creates and finds worktrees; resolved once in the constructor: self-host → framework repo root; target → `join(targetReposDir, owner, repo)` (new) | cwd, working directory, base repo path |
| **Launch Boundary** | The entry point of a process (cron module scope, `adwMerge.main()`, `initializeWorkflow`) where exactly one `GitContext` is constructed from authoritative launch identity and threaded downward; no downstream code reconstructs it (new) | startup, process entry, initialization |
| **Boundary Constructor** | The thin ADW adapter (`adws/core/launchGitContext.ts`) that builds a `GitContext` at each Launch Boundary from `--target-repo` arguments or event payload; resolves token and `GitIdentity` and calls `ensureAppAuthForRepo` for not-yet-migrated call sites (new) | launch adapter, startup context builder |
| **Self-Host** | The `selfHost: boolean` discriminator on `GitContextOptions`; `true` means ADW is operating on its own framework repo, resolving Base Path to the framework repo root; `false` means a target repo, resolving to the target workspace (new) | framework mode, dogfood mode |
| **Per-Command Auth Injection** | The mechanism by which a `GitContext` applies its token and `GitIdentity` to each spawned subprocess's environment via `commandEnv()` without ever mutating `process.env`; the structural fix for the GH\_TOKEN bleed class of bugs (new) | env injection, token injection |

## Providers and platforms

| Term | Definition | Aliases to avoid |
|------|-----------|-----------------|
| **Platform** | A code hosting service: `github`, `gitlab`, or `bitbucket` | Host, service, provider |
| **Forge** | A development platform such as GitHub, GitLab, or Jira, seen through the Issue Tracker, Code Host, and Board Manager ports. A forge name selects which adapters `forgeProviders()` assembles; the library that ships them is `@paysdoc/devplatform` | Platform (when the port view is meant), vendor, backend |
| **Code Host** | The platform-agnostic interface for repository and Pull Request operations | VCS provider, git host |
| **Issue Tracker** | The platform-agnostic interface for Issue retrieval, commenting, and status transitions | Ticket system, project tracker |
| **Repo Context** | An immutable bundle of Issue Tracker, Code Host, working directory, and Repo Identifier passed through the Workflow | Provider context, platform context |

## Recovery and error handling

| Term | Definition | Aliases to avoid |
|------|-----------|-----------------|
| **Recovery State** | Persisted checkpoint data (last completed Stage, ADW ID, branch, plan path, PR URL) enabling Workflow resumption | Resume state, checkpoint |
| **Context Overextension** | The condition where an Agent's context has grown beyond useful limits, manifesting as either Compaction or Token Limit | Context overflow, memory pressure |
| **Compaction** | A symptom of Context Overextension where Claude Code proactively compresses the conversation, degrading context quality; the Agent keeps running but with reduced fidelity | Context compression, context truncation |
| **Token Limit** | A symptom of Context Overextension where the context window is exhausted, forcibly stopping the Agent; no further work is possible in that session | Context overflow, max tokens, token exhaustion |
| **Context Reset** | The remedy for Context Overextension: restart the Agent step from a clean context, tracked as a count (`contextResetCount`) that does NOT increment the Retry counter | Continuation, auto-resume, extension |
| **Retry** | A logical re-attempt of a Phase after failure (e.g., test failure, review Blocker), tracked separately from Context Resets | Re-run, re-execution |
| **Pause** | A Workflow suspension triggered by rate limits or billing limits, detected and resumed by the Pause Queue Scanner | Suspend, halt, throttle |
| **In-Process Wait** | The Phase Runner sleeping through a `five_hour` rate limit with a known reset time (`decideRateLimitWait`/`sleepUntil` in `rateLimitWaitPolicy.ts`) and retrying the same Phase in place, rather than exiting the process to a Pause; falls through to Pause when the limit type isn't `five_hour` or no reset time is reported | In-process retry, wait plan, rate-limit backoff |

## Orchestrator coordination

| Term | Definition | Aliases to avoid |
|------|-----------|-----------------|
| **Spawn Lock** | A per-issue file lock (managed by `spawnGate.ts`) that prevents two triggers from launching duplicate orchestrators for the same issue simultaneously | Mutex, semaphore, gate |
| **Candidate** | An issue presented by the cron sweep or webhook event to the trigger layer for evaluation and potential spawning | Queued issue, pending issue |
| **Candidate Decision** | The outcome of `evaluateCandidate` — one of `spawn_fresh`, `take_over_adwId`, `defer_live_holder`, or `skip_terminal` — that tells the trigger what to do next | Spawn decision, routing decision |
| **Takeover** | The recovery action where a new orchestrator claims an abandoned or dead-running workflow, resets the Worktree, reconciles remote state, and resumes from the derived Stage | Recovery, resume, restart |
| **Process Liveness** | A PID + process-start-time check (`processLiveness.ts`) that determines whether a recorded orchestrator process is still alive without relying on the Spawn Lock alone | Heartbeat check, health check |
| **Top-Level State** | The state file (`agents/{adwId}/state.json`) that records an orchestrator's active Stage, PID, branch name, and `lastSeenAt` timestamp for recovery and liveness decisions | Orchestrator state, workflow state file |
| **Heartbeat** | A periodic write to the Top-Level State's `lastSeenAt` field, proving the orchestrator is still making progress; consumed by the Hung Orchestrator Detector | Tick, keepalive, ping |
| **Worktree Reset** | The deterministic operation that resets a Worktree to `origin/<branch>` before a Takeover, discarding any partial artifacts from the previous orchestrator run | Worktree clean, worktree restore |
| **Remote Reconcile** | The process of deriving an authoritative Stage from remote GitHub artifacts (open PR, merged PR, branch existence) rather than from the potentially stale local state file | State derivation, remote stage sync |
| **Live Holder** | An orchestrator whose Spawn Lock is held and whose PID is confirmed alive by Process Liveness; a Candidate arriving at a Live Holder issue is deferred | Active owner, lock holder |
| **Split-Brain** | The failure mode where two orchestrators run against the same issue simultaneously, each believing it is the canonical owner; caused by running triggers on two hosts | Duplicate spawn, dual-owner |
| **Merge Blocked** | A terminal-until-human Stage (`merge_blocked`) reached when either (a) `no_pr_found` exhausts its bounded retry budget or (b) `merge_failed` exhausts `MAX_AUTO_MERGE_ATTEMPTS`. Non-retriable by the automatic cron sweep; recoverable only via an explicit **Retry Directive**. Posts an explanatory issue comment naming the cause. `pr_closed` still routes to `discarded` (operator intent). | merge failed, merge error, blocked merge |
| **Retry Directive** | The comment command `## Retry` posted on an issue, mirroring `## Cancel`. When processed, resets a `merge_blocked` workflow to `awaiting_merge` and clears the PR-resolution retry counter (`mergeRetryCount`), allowing the cron to re-dispatch `adwMerge` on the next tick; re-arms a `human_gated` or `review_failed` workflow as `phase_timeout`; and respawns a `paused` workflow. No-op for `paused_auth`, for any running stage, and for every other stage. | retry, re-merge, ## Retry |
| **Cancel Directive** | The comment command `## Cancel` posted on an issue that triggers a scorched-earth workflow reset: kills the running orchestrator, removes the Worktree, clears comments, and resets the issue to `abandoned` for re-spawn. Heavier than **Retry Directive**. | ## Cancel, cancel command |

## Configuration

| Term | Definition | Aliases to avoid |
|------|-----------|-----------------|
| **Project Config** | The collection of `.adw/` files in a target repository that configure ADW behavior for that project | Settings, project settings |
| **Commands Config** | The `.adw/commands.md` file mapping build/test/lint/install commands for a target project | Build config, toolchain config |

## Relationships

- A **Workflow** is identified by exactly one **ADW ID** and processes exactly one **Issue**
- An **Orchestrator** composes one or more **Phases** into a **Workflow**
- A **Phase** progresses through multiple **Stages** and spawns one or more **Agents**
- An **Issue** is assigned an **Issue Type** through **Classification**
- An **ADW Command** overrides **Issue Type** routing to select a specific **Orchestrator**
- A **Build** operates in **TDD Mode** when **Scenarios** tagged with the Issue's number exist
- A **Review** produces **Blockers** (auto-fixed by **Patch**) and **Tech Debt** (logged only)
- Every **Orchestrator** with a Scenario Phase reconciles **Plans** with **Scenarios** through **Alignment**, which is single-pass; the multi-round **Plan Validation** is not run
- **Context Overextension** manifests as **Compaction** (quality degradation) or **Token Limit** (hard stop); both are remedied by **Context Reset**
- A **Context Reset** does NOT increment the **Retry** counter -- they are independent tracking dimensions
- A **Phase Cost Record** belongs to exactly one **Phase** and one model within a **Workflow**
- A **Repo Context** bundles an **Issue Tracker** and **Code Host** for a single **Platform**
- Each **Workflow** operates in its own **Worktree** on a dedicated **Branch**
- A **Candidate Decision** is returned by `evaluateCandidate` for every **Candidate** before any spawn
- A **Live Holder** causes a `defer_live_holder` **Candidate Decision**; a dead-running or abandoned orchestrator triggers a **Takeover**
- **Worktree Reset** always precedes **Remote Reconcile** on the **Takeover** path
- A **Heartbeat** proves orchestrator liveness independently of **Process Liveness** (the latter checks the OS; the former shows the orchestrator is making progress)
- **Split-Brain** cannot be detected by host-local primitives (**Spawn Lock**, **Process Liveness**, **Heartbeat**) — it requires operator intervention via `## Cancel`
- A **GitContext** is constructed exactly once per process at its **Launch Boundary** by the **Boundary Constructor**; it is threaded downward and never reconstructed from ambient state
- **Per-Command Auth Injection** via `commandEnv()` means two **GitContext** instances in one process can never observe each other's token — **GH\_Token** bleed is structurally impossible
- **Base Path** is resolved in the **GitContext** constructor from the **Self-Host** discriminator: `selfHost=true` → framework repo root; `selfHost=false` → `join(targetReposDir, owner, repo)`
- A **GitIdentity** is injected into every subprocess environment by its **GitContext** — never resolved lazily at command time and never stored in `process.env`

## Example dialogue

> **Dev:** "When a new Issue comes in, how does ADW decide what to run?"
>
> **Domain expert:** "First, Classification examines the Issue for an explicit ADW Command. If it finds `/adw_sdlc`, that directly selects the SDLC Orchestrator. If no command is found, it falls back to AI-based Classification to determine the Issue Type -- `/feature`, `/bug`, `/chore`, or `/pr_review` -- and the Issue Type maps to a default Orchestrator."
>
> **Dev:** "So a `/feature` and a `/bug` both route to the SDLC Orchestrator?"
>
> **Domain expert:** "Yes. The SDLC Orchestrator runs the full pipeline: Install, Plan and Scenario in parallel, then Alignment, Build, Test, Review, Document. A `/chore` runs a shorter pipeline with no Scenario Phase."
>
> **Dev:** "What's the difference between Plan Validation and Alignment?"
>
> **Domain expert:** "Plan Validation was the older, multi-round approach. The Validation Agent compared the Plan against tagged Scenarios, and if there were mismatches, the Resolution Agent tried to fix them -- up to a retry limit. No Orchestrator runs it today. Alignment is what the pipeline uses: one Agent reads both in a single pass, reconciles what it can, and flags the rest as warnings without halting."
>
> **Dev:** "If the Build Agent hits the token limit mid-build, does that count as a Retry?"
>
> **Domain expert:** "No. That's Context Overextension -- specifically a Token Limit. The remedy is a Context Reset: restart the Agent step from a clean context. It doesn't increment the Retry counter. A Retry only happens on a logical failure, like when tests fail or Review finds Blockers. The Phase Cost Record tracks both dimensions separately."
>
> **Dev:** "What about Compaction? Is that the same thing?"
>
> **Domain expert:** "Same remedy -- Context Reset -- but a different symptom. Compaction means Claude Code proactively compressed the conversation. The Agent kept running but with degraded context. Token Limit means the Agent was forcibly stopped. Both are Context Overextension, both get a Context Reset, but they tell you different things about the Workflow's health."

## Resolved ambiguities

These ambiguities were identified and resolved. The resolutions are reflected in the glossary above. This section documents the decisions for future reference.

- **"Phase" vs "Stage"** (resolved): Distinct hierarchy levels. **Phase** = high-level operation (Plan, Build, Test). **Stage** = granular checkpoint (e.g., `plan_created`, `build_running`). Stages follow `{phase}_{action}` naming. Code change required: rename `implementing` → `build_running`, `implemented` → `build_completed`, `implementation_committing` → `build_committing`.

- **"Build" vs "implement"** (resolved): **Build** is the canonical Phase name. `/implement` and `/implement-tdd` are the slash commands that execute within the Build Phase. Avoid saying "implementation phase."

- **"Issue" vs "Work Item"** (resolved): **Issue** is the universal term. `WorkItem` type to be renamed to `Issue` in provider layer. All platforms ADW supports (GitHub, GitLab, Jira) use "issue" natively.

- **"PR" vs "Merge Request"** (resolved): **Pull Request** is the universal term. `MergeRequest` type to be renamed to `PullRequest`, `CreateMROptions` → `CreatePROptions`, `MergeRequestResult` → `PullRequestResult`. "PR" is acceptable shorthand.

- **"Retry" vs "Continuation"** (resolved): Distinct mechanisms. **Retry** = logical failure re-attempt. **Context Reset** = recovery from Context Overextension. `continuationCount` to be renamed to `contextResetCount`.

- **"Validation" vs "Alignment"** (resolved): Distinct approaches. **Plan Validation** = multi-round with hard failure. **Alignment** = single-pass with warnings. **Plan Validation** is not run by any **Orchestrator**; **Alignment** is the one in use. Fix vocabulary in generated `app_docs/` to use terms precisely.

- **"Compaction" vs "Token Limit"** (resolved): Both are symptoms of **Context Overextension**. **Compaction** = proactive context compression (quality degradation). **Token Limit** = hard context exhaustion (forced stop). Same remedy: **Context Reset**. New umbrella term "Context Overextension" introduced.
