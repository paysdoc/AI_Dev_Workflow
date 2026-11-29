# AI Developer Workflow (ADW) System

ADW automates software development by integrating GitHub issues with Claude Code CLI to classify issues, generate plans, implement solutions, and create pull requests.

## Key Concepts

### ADW ID
Each workflow run is assigned a unique 8-character identifier (e.g., `a1b2c3d4`). This ID:
- Tracks all phases of a workflow (plan → build → test → review → document)
- Appears in GitHub comments, commits, and PR titles
- Creates an isolated workspace at `agents/{adwId}/`
- Enables resuming workflows and debugging

### State Management
ADW uses persistent state files (`agents/{adwId}/adw_state.json`) to:
- Share data between workflow phases
- Enable workflow composition and chaining
- Track essential workflow data:
  - `adwId`: Unique workflow identifier
  - `issueNumber`: GitHub issue being processed
  - `branchName`: Git branch for changes
  - `planFile`: Path to implementation plan
  - `issueClass`: Issue type (`/chore`, `/bug`, `/feature`)

### Workflow Composition
Workflows can be:
- Run individually (e.g., just planning or just building)
- Combined in orchestrator scripts (e.g., `adwPlanBuildTestReview.tsx` runs plan, build, test, and review phases)

## Quick Start

### 1. Set Environment Variables

```bash
export GITHUB_REPO_URL="https://github.com/owner/repository"
# Optional: leave ANTHROPIC_API_KEY unset to run every agent on your Claude subscription (log in once with `claude auth login`).
# Setting it moves billing for every agent ADW starts from the subscription to the Anthropic API.
# export ANTHROPIC_API_KEY="sk-ant-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
export CLAUDE_CODE_PATH="/path/to/claude"  # Optional, defaults to "claude"
export GITHUB_PAT="ghp_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"  # Optional, only if using different account than 'gh auth login'
```

### 2. Install Prerequisites

```bash
# GitHub CLI
brew install gh              # macOS
# or: sudo apt install gh    # Ubuntu/Debian
# or: winget install --id GitHub.cli  # Windows

# Claude Code CLI
# Follow instructions at https://docs.anthropic.com/en/docs/claude-code

# Node.js dependencies (tsx is included as a devDependency)
bun install

# Authenticate GitHub
gh auth login
```

### 3. Run ADW

```bash
# Process a single issue manually (plan + build)
bunx tsx adws/adwPlanBuild.tsx 123

# Process a single issue with testing (plan + build + test)
bunx tsx adws/adwPlanBuildTest.tsx 123

# Process with review (plan + build + test + review)
bunx tsx adws/adwPlanBuildTestReview.tsx 123

# Process with review but skip tests (plan + build + review)
bunx tsx adws/adwPlanBuildReview.tsx 123

# Process with documentation (plan + build + document)
bunx tsx adws/adwPlanBuildDocument.tsx 123

# Run complete SDLC (plan + build + test + review + document)
bunx tsx adws/adwSdlc.tsx 123

# Run individual phases
bunx tsx adws/adwPlan.tsx 123               # Planning phase only
bunx tsx adws/adwBuild.tsx 123 <adw-id>     # Build phase only (requires existing plan)
bunx tsx adws/adwTest.tsx [adw-id]          # Testing phase only
bunx tsx adws/adwDocument.tsx [adw-id]      # Documentation phase only
bunx tsx adws/adwPatch.tsx 123 [adw-id]     # Direct patch from issue

# Run continuous monitoring (polls every 20 seconds)
bunx tsx adws/triggers/trigger_cron.ts

# Start webhook server (for instant GitHub events)
bunx tsx adws/triggers/trigger_webhook.ts
```

## ADW Workflow Scripts

### Individual Phase Scripts

#### adwPlan.tsx - Planning Phase
Creates implementation plans for GitHub issues.

**Requirements:**
- GitHub issue number
- Issue must be open and accessible

**Usage:**
```bash
bunx tsx adws/adwPlan.tsx <issueNumber> [adw-id]
```

**What it does:**
1. Fetches issue details from GitHub
2. Classifies issue type (`/chore`, `/bug`, `/feature`)
3. Creates feature branch with semantic naming
4. Generates detailed implementation plan
5. Commits plan as `{adwId}_plan_spec.md`
6. Creates/updates pull request
7. Outputs state JSON for chaining

#### adwBuild.tsx - Implementation Phase
Implements solutions based on existing plans.

**Requirements:**
- Existing plan file (from `adwPlan.tsx` or manual)

**Usage:**
```bash
# With explicit arguments
bunx tsx adws/adwBuild.tsx <issueNumber> <adw-id>
```

**What it does:**
1. Locates existing plan file
2. Implements solution per plan specifications
3. Commits implementation changes
4. Updates pull request

#### adwTest.tsx - Testing Phase
Runs test suites and handles test failures.

**Usage:**
```bash
bunx tsx adws/adwTest.tsx [adw-id] [--cwd <path>]
```

**Requirements:**
- Working directory with test suite
- Optional: E2E test setup

**What it does:**
1. Runs unit test suite with automatic failure resolution
2. Runs E2E tests (browser automation) with automatic failure resolution
3. Auto-resolves test failures (up to MAX_TEST_RETRY_ATTEMPTS attempts)
4. Reports pass/fail results

#### adwPrReview.tsx - Review Phase
Reviews implementation against specifications.

**Requirements:**
- Existing specification file
- Completed implementation
- ADW ID is required

**Usage:**
```bash
bunx tsx adws/adwPrReview.tsx <issueNumber> <adw-id> [--skip-resolution]
```

**What it does:**
1. Locates specification file
2. Reviews implementation for spec compliance
3. Captures screenshots of functionality
4. Identifies issues (blockers, tech debt, skippable)
5. Auto-resolves blockers (unless `--skip-resolution`)
6. Uploads screenshots to cloud storage
7. Posts detailed review report

#### adwDocument.tsx - Documentation Phase
Generates comprehensive documentation using the `/document` skill.

**Usage:**
```bash
bunx tsx adws/adwDocument.tsx [adw-id] [--cwd <path>]
```

**Requirements:**
- ADW ID (optional, auto-generated if not provided)

**What it does:**
1. Analyzes git diff against the default branch
2. Generates technical documentation in `app_docs/`
3. Updates conditional docs registry
4. Optionally includes screenshots from review phase

#### adwPatch.tsx - Direct Patch Workflow
Creates direct patches from GitHub issues without a full plan cycle.

**Usage:**
```bash
bunx tsx adws/adwPatch.tsx <issueNumber> [adw-id] [--cwd <path>]
```

**Requirements:**
- GitHub issue number

**What it does:**
1. Fetches GitHub issue details
2. Creates a targeted patch plan using the `/patch` skill
3. Implements the patch using the build agent
4. Commits changes and creates PR
5. Skips full planning phase

### Orchestrator Scripts

#### adwPlanBuild.tsx - Plan + Build
Runs the baseline gate, install, planning, building, unit tests and PR creation. It writes no scenarios and runs no plan/scenario alignment.

**Usage:**
```bash
bunx tsx adws/adwPlanBuild.tsx <issueNumber> [adw-id]
```

#### adwPlanBuildTest.tsx - Plan + Build + Test
Full pipeline with automated testing.

**Usage:**
```bash
bunx tsx adws/adwPlanBuildTest.tsx <issueNumber> [adw-id]
```

**Phases:**
1. Planning (creates implementation spec)
2. Building (implements solution)
3. Unit tests with the static checks (auto-fixes failures)
4. Scenario test-and-fix loop (runs `@regression` and the issue's own scenarios, if any, auto-fixes failures; this orchestrator writes no scenarios)
5. PR creation and proof publish

#### adwPlanBuildTestReview.tsx - Plan + Build + Test + Review
Complete pipeline with quality review.

**Usage:**
```bash
bunx tsx adws/adwPlanBuildTestReview.tsx <issueNumber> [adw-id]
```

**Phases:**
1. Planning (creates implementation spec), in parallel with scenario writing (writes the issue's BDD scenarios)
2. Plan/scenario Alignment (reconciles the plan with the scenarios in a single pass)
3. Building (implements solution)
4. Testing (ensures functionality)
5. Review (validates against spec, auto-fixes issues)

#### adwPlanBuildReview.tsx - Plan + Build + Review
Pipeline with review, which is reached only when the static checks, unit tests and scenarios are green.

**Usage:**
```bash
bunx tsx adws/adwPlanBuildReview.tsx <issueNumber> [adw-id]
```

**Phases:**
1. Planning (creates implementation spec), in parallel with scenario writing (writes the issue's BDD scenarios)
2. Plan/scenario Alignment (reconciles the plan with the scenarios in a single pass)
3. Building (implements solution; the build agent also writes the step definitions the scenarios need)
4. Unit tests with the static checks (auto-fixes failures)
5. Scenario test-and-fix loop (runs `@regression` and the issue's own scenarios, auto-fixes failures)
6. Review (judges the change against the issue and its evidence, auto-fixes blockers)
7. PR creation

**Note:** The review runs nothing: the machine gates have decided the checks before it is called, and a gate that cannot be made green ends the run with an error, no review and no pull request. The review judges what a machine cannot: scope, scenario fidelity, the per-issue images of a `web` repository, the coding guidelines and the guidance for the application type.

#### adwPlanBuildDocument.tsx - Plan + Build + Document
Fast documentation pipeline skipping tests and review.

**Usage:**
```bash
bunx tsx adws/adwPlanBuildDocument.tsx <issueNumber> [adw-id]
```

**Phases:**
1. Planning (creates implementation spec)
2. Building (implements solution)
3. PR creation
4. Document (generates documentation without screenshots)

#### adwChore.tsx - Chore Pipeline with LLM Diff Gate
Dedicated chore pipeline with automatic approval guarded by an LLM diff evaluator.

**Usage:**
```bash
bunx tsx adws/adwChore.tsx <issueNumber> [adw-id]
```

**Phases:**
1. Install (installs dependencies)
2. Planning (creates implementation spec)
3. Building (implements solution)
4. Testing (unit tests only)
5. PR (creates pull request)
6. Diff Evaluation (Haiku classifies diff as `safe` or `regression_possible`)
   - `safe` → auto-approve + auto-merge
   - `regression_possible` → review → document → auto-merge; a review that still has blockers after its retries stops at `review_failed` instead (no document, no PR, no approval)

**Notes:**
- No scenario writer or plan-scenario alignment on this path
- Diff verdict is posted as an audit comment on the issue
- On agent failure, defaults to `regression_possible` (fail-safe)

#### adwMerge.tsx - Merge Orchestrator
Thin merge orchestrator for `awaiting_merge` handoff — called by the cron trigger when a workflow has exited and left its PR open for merging.

**Usage:**
```bash
bunx tsx adws/adwMerge.tsx <issueNumber> <adw-id> [--target-repo owner/repo]
```

**What it does:**
1. Reads the top-level state file for the given ADW ID
2. Looks up the PR by branch via GitHub CLI
3. If already merged: writes `completed` to state, posts comment, exits
4. If closed (not merged): writes `discarded` to state, exits
5. If open: syncs a worktree to the PR branch and runs the merge loop (`mergeWithConflictResolution`, at most `MAX_AUTO_MERGE_ATTEMPTS` attempts). Each attempt starts with the local merge check, a fresh fetch and a dry-run merge of `origin/<base>`. A branch that does not hold the fetched tip then gets the base merged in: a plain merge, or `/resolve_conflict` when the check found conflicts. A branch that already holds the tip is merged without a re-run, as before
6. Pushes the branch. When base commits came in that no run has covered yet, installs what they may have added and re-runs `@regression` and `@adw-{issue}` through the scenario test phase on the merged code (`rerunScenariosOnMergedBranch`). No fix loop runs
7. Asks the forge to merge. After a re-run it does so only when both suites are green and the base has not moved on during the run. A base that moved on, or a merge call the forge refuses while the base holds commits the branch lacks, sends the loop back to step 5, and the new commits are brought in and tested again
8. On success: writes `completed` and posts completion comment
9. If the merge cannot be completed: posts failure comment, writes `merge_blocked` (`## Retry` returns the workflow to `awaiting_merge`)
10. If a re-run is red: merges nothing, starts no fix agent, writes `human_gated` with `parkReason: post_merge_bdd_red` and posts one park comment. It lists the merged-in base commits, the files that conflicted and each failing scenario with its error, says that the branch passed on its own and fails combined with the base branch, and gives the remedy: fix by hand and push, or comment `## Retry`. A push alone wakes nothing, so a fix pushed by hand needs `## Retry` as well. `## Retry` re-arms the workflow to `phase_timeout` under the same ADW ID: the resumed `adwSdlc` run skips plan, scenario authoring, alignment, build and PR creation, re-runs install, unit tests, the scenario fix loop, review and document, and ends at `awaiting_merge`, where `adwMerge` runs again. `## Continue` waives nothing for this park

**Notes:**
- Does NOT use `initializeWorkflow()` — reads state directly, no worktree setup
- Spawned by the cron trigger when it detects an `awaiting_merge` issue
- The re-run reads `.adw/` from the merged worktree. A repository with no scenarios configured, or with an `N/A` run-by-tag command, has nothing to re-run and is merged as before. A dev server that does not start, a failed install, a missing `## Application Type`, or any error in the re-run makes it red. A device that does not boot parks the workflow as `device_boot_failed` instead
- A base that cannot be fetched is not merged in and no suite is re-run; the merge is asked for as before
- The run's output, the re-run's included, is in `logs/<adwId>/merge.log`; the re-run's proof is written to `agents/<adwId>/scenario-test/`
- Holds the issue's spawn lock for its whole run; the dev-server and device janitors leave the worktree processes and the devices of an issue alone while a live process other than themselves holds its lock

#### adwSdlc.tsx - Complete SDLC
Full Software Development Life Cycle automation.

**Usage:**
```bash
bunx tsx adws/adwSdlc.tsx <issueNumber> [adw-id]
```

**Phases:**
1. **Plan**: Creates detailed implementation spec
2. **Scenarios**: Writes the issue's BDD scenarios in parallel with Plan, one per acceptance criterion observable at a Real Boundary; writes none, and says why, when the issue has no behaviour at a Real Boundary
3. **Alignment**: Reconciles the plan with the scenarios in a single pass, recording unresolvable conflicts as warnings
4. **Build**: Implements the solution
5. **Test**: Runs comprehensive test suite
6. **Review**: Validates implementation vs spec
7. **Document**: Generates technical and user docs (includes review screenshots)
8. **PR**: Creates pull request

**Output:**
- Feature implementation
- Passing tests
- Review report with screenshots
- Complete documentation in `app_docs/`

## Single-host constraint

For a given repository, only one host may run `trigger_cron.ts` and `trigger_webhook.ts` at a time. This is a deployment convention, not enforced by code. Running two hosts against the same repo is **undefined territory** — not a performance tradeoff — and the design makes no attempt to recover from it.

### Why the primitives do not cross machines

All ADW coordination primitives are scoped to the local host:

- **`spawnGate`** ([`adws/triggers/spawnGate.ts`](triggers/spawnGate.ts)): a per-issue filesystem lock in the local workspace. Two hosts each acquire their own lock file on their own disk — both succeed simultaneously.
- **PID + start-time liveness**: process identity is local to the OS instance. A PID on a remote host is meaningless here.
- **Heartbeat writes**: the heartbeat ticker writes to a local state file. A remote orchestrator produces no heartbeat visible to the local host.
- **`worktreeReset`**: operates on the local git worktree only. It cannot see or affect a worktree on another machine.

None of these coordinate across hosts. Refer to [`docs/prd/orchestrator-coordination-resilience.md`](../docs/prd/orchestrator-coordination-resilience.md) for the full design rationale.

### Split-brain failure mode

When two hosts both pick up the same issue on the same cron tick:

1. **Both pass `spawnGate`** — lock files live on different disks; both acquisitions succeed.
2. **Both spawn an orchestrator** — each creates or resets its own git worktree, each starts pushing commits to `feature-issue-<N>-<slug>`.
3. **Push conflict** — the second host hits a non-fast-forward rejection; or, if LLM slug generation produces a different branch name, both hosts open separate PRs against the same issue number.
4. **Liveness is blind** — `hungOrchestratorDetector` only sees local PIDs. The remote-host orchestrator is invisible, so the local hung detector cannot reclaim it and the local cron cannot defer to it.
5. **Stage cache diverges** — each host's `workflowStage` cache reflects its own local artifacts. The `remoteReconcile` read-then-reverify loop can resolve a single stage from remote comments, but both hosts reach that conclusion independently and may take conflicting actions on the same remote state.

Outcomes are not predictable. Do not attempt to tune this by throttling cron frequency — there is no safe configuration for two hosts sharing one repo.

### Escape hatch: `## Cancel`

`## Cancel` is the last-resort manual override when a split-brain is already in progress or an issue is otherwise stuck. Post a comment containing exactly:

```
## Cancel
```

on the affected issue. The next cron cycle or webhook event that processes the comment will:

- Kill orchestrator agent processes (SIGTERM → SIGKILL)
- Remove all git worktrees and local branches for the issue
- Delete `agents/{adwId}/` state directories
- Clear all ADW GitHub comments on the issue
- Re-add the issue to the spawn queue so it picks up cleanly on the next cycle

See [`app_docs/feature-9jpn7u-replace-clear-with-cancel.md`](../app_docs/feature-9jpn7u-replace-clear-with-cancel.md) for full implementation details.

**Important:** `## Cancel` only cleans up on the host whose cron or webhook processes the directive first. If split-brain is active, the operator may need to post `## Cancel` a second time after the other host posts its next comment, to ensure both sides settle.

### How to detect split-brain

- Duplicate ADW GitHub comments on the same issue with **different `adwId` values**
- Two remote branches matching `feature-issue-<N>-*` (check with `git branch -r | grep feature-issue-<N>`)
- Two `agents/*/adw_state.json` files on different hosts both referencing the same issue number

### Recovery procedure

1. Stop `trigger_cron.ts` and `trigger_webhook.ts` on the non-canonical host.
2. Post `## Cancel` on every affected issue and wait for the next cron cycle to process it.
3. If the second host picks up a new comment before settling, post `## Cancel` again.
4. Confirm only one host has cron/webhook running before resuming normal operation.

### Automation Triggers

#### trigger_cron.ts - Polling Monitor
Continuously monitors GitHub for triggers.

**Usage:**
```bash
bunx tsx adws/triggers/trigger_cron.ts
```

**Triggers on:**
- New issues with no comments
- Any issue where latest comment is exactly "adw"
- Polls every 20 seconds

**Workflow selection:**
- Bug issues → `adwSdlc.tsx`
- Chore issues → `adwChore.tsx`
- Feature issues → `adwSdlc.tsx`
- PR review issues → `adwPlanBuild.tsx`

#### trigger_webhook.ts - Real-time Events
Webhook server for instant GitHub event processing.

**Usage:**
```bash
bunx tsx adws/triggers/trigger_webhook.ts
```

**Configuration:**
- Default port: 8001 (falls back to a random available port if 8001 is in use, unless `GITHUB_WEBHOOK_SECRET` is set — then it throws an error to prevent breaking the Cloudflare tunnel)
- Endpoints:
  - `/webhook` - GitHub event receiver
  - `/health` - Health check
- GitHub webhook settings:
  - Payload URL: `https://adw.paysdoc.nl/webhook`
  - Content type: `application/json`
  - Events: `issues`, `issue_comment`, `pull_request`, `pull_request_review`, `pull_request_review_comment`

**Security:**
- When `GITHUB_WEBHOOK_SECRET` is set: validates GitHub `x-hub-signature-256` HMAC-SHA256 signatures, rejects invalid/missing signatures with HTTP 401
- When `GITHUB_WEBHOOK_SECRET` is not set: all requests pass through without validation (backward compatible)

#### Dependabot bump PRs (outside the pipeline)

**What:** [`.github/dependabot.yml`](../.github/dependabot.yml) watches the npm registry for `@paysdoc/devplatform` only, weekly, and opens its PRs against the branch its `target-branch` key names. PRs are labelled `dependencies` and come from branches like `dependabot/bun/paysdoc/devplatform-<version>`.

**Merged by hand:** a human reviews the bump (check the library changelog, run `bun install`, `bun run test`, `bun run test:unit`, `bun run lint:git-guard`) and merges it. ADW never reviews or auto-merges these PRs.

**Why ADW ignores them:** every ADW trigger is keyed by an issue, and bot PRs have none.
- The webhook handles `pull_request` only for `closed`, and resolves the issue from an `issue-N` pattern in the head branch. Dependabot branches don't match, so there is no abandonment handling.
- `pull_request_review` / `pull_request_review_comment` events and cron's PR review-comment poll resolve the PR's linked issue from the same branch pattern and skip issue-less PRs.
- Cron's issue poll lists issues only, never PRs.

**Rules:**
- Do **not** add any `adw:*` label to a Dependabot PR.
- Do **not** post ADW directives (`## Continue`, `## Cancel`, `## Retry`) as comments on it. PR conversation comments reach the webhook as `issue_comment` events keyed by the PR number and would go through the issue-comment path.
- Use Dependabot's own commands (`@dependabot rebase`, `@dependabot recreate`) instead.

## How ADW Works

1. **Issue Classification**: Analyzes GitHub issue and determines type:
   - `/chore` - Maintenance, documentation, refactoring
   - `/bug` - Bug fixes and corrections
   - `/feature` - New features and enhancements

2. **Planning**: `planAgent` creates implementation plan with:
   - Technical approach
   - Step-by-step tasks
   - File modifications
   - Testing requirements

3. **Scenarios and Alignment**: in the orchestrators that write scenarios (`adwSdlc`, `adwPlanBuildReview`, `adwPlanBuildTestReview`), the Scenario phase runs `/scenario_writer` in parallel with planning, then `alignmentAgent` reconciles the two:
   - Writes one scenario per acceptance criterion observable at a Real Boundary declared under `## Real Boundaries` in `.adw/scenarios.md`, tagged `@adw-{issueNumber}` and `@boundary-<name>`
   - Writes none, and states why, when the issue has no behaviour at a Real Boundary
   - Alignment reads the plan and the scenarios in a single pass and records what it cannot reconcile as warnings instead of halting the workflow
   - Alignment is skipped when no tagged scenario files are found

4. **Implementation**: `buildAgent` executes the plan:
   - Analyzes codebase
   - Implements changes
   - Runs tests
   - Ensures quality

5. **Integration**: Creates git commits and pull request:
   - Semantic commit messages
   - Links to original issue
   - Implementation summary

## Common Usage Scenarios

### Process a bug report
```bash
# User reports bug in issue #789
bunx tsx adws/adwSdlc.tsx 789
# ADW analyzes, creates fix, and opens PR
```

### Run full pipeline
```bash
# Complete pipeline with testing
bunx tsx adws/adwPlanBuildTest.tsx 789
# ADW plans, builds, and tests the solution
```

### Run complete SDLC
```bash
# Full SDLC with review and documentation
bunx tsx adws/adwSdlc.tsx 789
# ADW plans, builds, tests, reviews, and documents the solution
# Creates comprehensive documentation in app_docs/
```

### Run individual phases
```bash
# Plan only
bunx tsx adws/adwPlan.tsx 789

# Build based on existing plan
bunx tsx adws/adwBuild.tsx 789 <adw-id>
```

### Enable automatic processing
```bash
# Start cron monitoring
bunx tsx adws/triggers/trigger_cron.ts
# New issues are processed automatically
# Users can comment "adw" to trigger processing
```

### Deploy webhook for instant response
```bash
# Start webhook server
bunx tsx adws/triggers/trigger_webhook.ts
# Configure in GitHub settings
# Issues processed immediately on creation
```

## Troubleshooting

### Environment Issues
```bash
# Check the environment (ANTHROPIC_API_KEY is optional; setting it moves billing from the Claude subscription to the API)
env | grep -E "(GITHUB|ANTHROPIC|CLAUDE)"

# Verify GitHub auth
gh auth status

# Test Claude Code
claude --version
```

### Common Errors

**"Claude Code CLI is not installed"**
```bash
which claude  # Check if installed
# Reinstall from https://docs.anthropic.com/en/docs/claude-code
```

**"Missing GITHUB_PAT"** (Optional - only needed if using different account than 'gh auth login')
```bash
export GITHUB_PAT=$(gh auth token)
```

**"Agent execution failed"**
```bash
# Check agent output
cat agents/*/sdlc_planner/raw_output.jsonl | tail -1 | jq .
```

### Debug Mode
```bash
export ADW_DEBUG=true
bunx tsx adws/adwPlanBuild.tsx 123  # Verbose output
```

## Configuration

### ADW Tracking
Each workflow run gets a unique 8-character ID (e.g., `a1b2c3d4`) that appears in:
- Issue comments: `a1b2c3d4_ops: ✅ Starting ADW workflow`
- Output files: `agents/a1b2c3d4/sdlc_planner/raw_output.jsonl`
- Git commits and PRs

### Model Selection
Edit `agents/claudeAgent.ts` to change model:
- `model: "sonnet"` - Faster, lower cost (default)
- `model: "opus"` - Better for complex tasks

### Modular Architecture
The system uses a modular TypeScript architecture with composable scripts:

- **State Management**: `core/agentState.ts` manages workflow state and chaining
- **Git Operations**: Split into `github/gitBranchOperations.ts` (branching) and `github/gitCommitOperations.ts` (commits/push)
- **Workflow Phases**: Phase implementations in `phases/`, with lifecycle split into `workflowInit.ts` and `workflowCompletion.ts`
- **Agent Integration**: Standardized Claude Code CLI interface in `agents/claudeAgent.ts` with process handling in `agents/agentProcessHandler.ts`
- **Shared CLI Utilities**: `core/orchestratorCli.ts` provides shared argument parsing for all orchestrators
- **Type Definitions**: TypeScript types in `types/dataTypes.ts`, `types/agentTypes.ts`

### Orchestrator Composition
Orchestrators combine phases internally, managing state between each step:
```bash
# Use an orchestrator that combines the phases you need
bunx tsx adws/adwPlanBuild.tsx 123              # plan + build
bunx tsx adws/adwPlanBuildTest.tsx 123           # plan + build + test
bunx tsx adws/adwPlanBuildReview.tsx 123         # plan + build + review
bunx tsx adws/adwPlanBuildDocument.tsx 123       # plan + build + document
bunx tsx adws/adwPlanBuildTestReview.tsx 123     # plan + build + test + review
bunx tsx adws/adwSdlc.tsx 123                   # plan + build + test + review + document
```

### Workflow Output Structure

Each ADW workflow creates an isolated workspace:

```
agents/
└── {adwId}/                     # Unique workflow directory
    ├── adw_state.json            # Persistent state file
    ├── {adwId}_plan_spec.md     # Implementation plan
    ├── planner/                  # Planning agent output
    │   └── raw_output.jsonl      # Claude Code session
    ├── implementor/              # Implementation agent output
    │   └── raw_output.jsonl
    ├── tester/                   # Test agent output
    │   └── raw_output.jsonl
    ├── reviewer/                 # Review agent output
    │   ├── raw_output.jsonl
    │   └── review_img/           # Screenshots directory
    ├── documenter/               # Documentation agent output
    │   └── raw_output.jsonl
    └── patch_*/                  # Patch resolution attempts

app_docs/                         # Generated documentation
└── features/
    └── {feature_name}/
        ├── overview.md
        ├── technical-guide.md
        └── images/
```

## Security Best Practices

- Store tokens as environment variables, never in code
- Use GitHub fine-grained tokens with minimal permissions
- Set up branch protection rules
- Require PR reviews for ADW changes
- Monitor API usage and set billing alerts

## Technical Details

### Core Components

**Agents** (`agents/`):
- `claudeAgent.ts` - Claude Code CLI integration and process spawning
- `agentProcessHandler.ts` - Agent process lifecycle management (extracted from claudeAgent)
- `planAgent.ts` - Planning agent implementation
- `validationAgent.ts` - Validation agent: compares plan behaviors against BDD scenario coverage; outputs structured JSON with aligned/mismatches/summary (not run by any orchestrator; Alignment replaced it)
- `resolutionAgent.ts` - Resolution agent: reconciles plan/scenario mismatches using the GitHub issue as sole source of truth (not run by any orchestrator; Alignment replaced it)
- `buildAgent.ts` - Build/implementation agent
- `testAgent.ts` - Testing agent with retry coordination
- `reviewAgent.ts` - Review agent
- `testRetry.ts` - Test failure retry logic
- `gitAgent.ts` - Git operations agent (branch name, commit)
- `patchAgent.ts` - Patch/quick-fix agent
- `prAgent.ts` - Pull request creation agent
- `documentAgent.ts` - Documentation generation agent
- `jsonlParser.ts` - JSONL output parsing (text, tool calls, progress)

**Core** (`core/`):
- `config.ts` - Configuration management (env vars, model maps, effort maps)
- `constants.ts` - Orchestrator identifier constants (`OrchestratorId`)
- `orchestratorCli.ts` - Shared CLI argument parsing utilities (eliminates duplication across orchestrators)
- `agentState.ts` - State management for workflow chaining
- `utils.ts` - Utility functions (ID generation, logging, slugify)
- `issueClassifier.ts` - Issue classification logic
- `workflowMapping.ts` - Issue-type-to-workflow-script mapping (extracted from issueClassifier)
- `projectConfig.ts` - Target repo `.adw/` project configuration loader
- `portAllocator.ts` - Random port allocation for dev servers
- `targetRepoManager.ts` - Target repo workspace cloning and management
- `orchestratorLib.ts` - Shared orchestrator stage management
- `stateHelpers.ts` - State file helper utilities
- `jsonParser.ts` - JSON extraction from mixed-format output
- `retryOrchestrator.ts` - Generic retry logic for phase execution

**Forge helpers** (`forge/`):
- `adwLabelProvisioning.ts` - ADW label catalogue provisioning (`ensureAdwLabelsExist`)
- `hitlBoardNotifier.ts` - HITL board-event Slack notifications for Review/Blocked transitions
- `issueLinkMarker.ts` - Canonical issue-link marker contract for PR bodies
- `linkedPrDetector.ts` - Linked merged/closed PR detection over `CodeHost.listPullRequests()`
- `prCommentDetector.ts` - PR review unaddressed-comment detection
- `proofCommentFormatter.ts` - Scenario-proof-to-markdown comment formatting
- `workflowCommentsBase.ts` - Base comment filtering and management
- `workflowCommentsIssue.ts` - Issue-specific workflow comments
- `workflowCommentsPR.ts` - PR-specific workflow comments

`adws/github/` was deleted in #823. Since issue #840, `adws/gitContext/` and `adws/providers/` are gone too: `GitContext` and the forge provider layer (GitHub/GitLab/Jira adapters, `forgeProviders()`) now come from the `@paysdoc/devplatform` npm package rather than living in this repo. `adws/forge/` above is the ADW-application layer built on top of the provider ports; the launch boundary (`adws/core/launchGitContext.ts`) constructs its `GitContext` directly and assembles providers by calling the library's `forgeProviders()`.

**VCS** (`vcs/`):
- `branchOperations.ts` - Branch management (create, checkout, delete, default branch detection)
- `commitOperations.ts` - Commit and push operations
- `index.ts` - VCS module exports
- `worktreeOperations.ts` - Worktree lifecycle orchestration
- `worktreeCreation.ts` - Worktree creation and setup
- `worktreeCleanup.ts` - Worktree removal and branch cleanup
- `worktreeQuery.ts` - Worktree listing and issue lookup

**Phases** (`phases/`):
- `autoMergePhase.ts` - Auto-approve and merge PR after review passes (non-fatal, last phase in review orchestrators)
- `planPhase.ts` - Planning phase implementation
- `planValidationPhase.ts` - Plan validation phase implementation (compares plan against BDD scenarios; not run by any orchestrator; Alignment replaced it)
- `buildPhase.ts` - Build phase implementation
- `scenarioTestPhase.ts` - BDD scenario test phase (runs `@adw-{issueNumber}` and `@regression` scenarios under the dev server the repository declares; a server that does not start is a failed review, and no scenario runs)
- `declaredDevServer.ts` - The dev server a repository declares in its raw `.adw/commands.md`, read the same way for the baseline and the scenario phase
- `unitTestPhase.ts` - Unit test phase (opt-in; BDD scenarios moved to scenarioTestPhase)
- `prPhase.ts` - PR creation phase implementation
- `documentPhase.ts` - Documentation phase implementation
- `prReviewPhase.ts` - PR review phase implementation
- `reviewPhase.ts` - Passive judge review phase (reads scenario proof, no dev server)
- `reviewRetryLoop.ts` - The review retry loop shared by every review orchestrator: the one owner of the review attempt counter, in which a failed dev-server start is a failed review that reaches the builder as a blocker with the server's output
- `workflowInit.ts` - Workflow initialization (issue fetch, worktree setup, state init)
- `workflowCompletion.ts` - Workflow completion and error handling
- `worktreeSetup.ts` - Gitignore management and Claude commands copy
- `prReviewCompletion.ts` - PR review test phase and completion handlers

**Orchestrators** (root `.tsx` files):
All orchestrators use shared CLI utilities from `core/orchestratorCli.ts` and constants from `core/constants.ts`.
- `adwPlan.tsx` - Planning phase workflow
- `adwBuild.tsx` - Implementation phase workflow
- `adwTest.tsx` - Standalone testing workflow
- `adwDocument.tsx` - Standalone documentation workflow
- `adwPatch.tsx` - Standalone direct patch workflow
- `adwPrReview.tsx` - Standalone PR review orchestration
- `adwMerge.tsx` - Merge orchestrator for `awaiting_merge` handoff
- `adwPlanBuild.tsx` - Plan + build orchestration
- `adwPlanBuildTest.tsx` - Plan + build + test orchestration
- `adwPlanBuildReview.tsx` - Plan + build + review orchestration
- `adwPlanBuildDocument.tsx` - Plan + build + document orchestration
- `adwPlanBuildTestReview.tsx` - Plan + build + test + review orchestration
- `adwSdlc.tsx` - Full SDLC orchestration (plan + build + test + review + document)
- `adwClearComments.tsx` - Clear ADW comments from GitHub issues
- `adwRegressionAudit.tsx` - File a one-off Regression Suite audit issue for a repository

**R2** (`r2/`):
- `r2Client.ts` - Cloudflare R2 client factory
- `bucketManager.ts` - R2 bucket creation and lifecycle rule management
- `uploadService.ts` - File upload logic with public URL construction
- `types.ts` - R2 type definitions

**Triggers** (`triggers/`):
- `trigger_cron.ts` - Cron-based polling monitor
- `trigger_webhook.ts` - Webhook-based event handler
- `cronIssueFilter.ts` - Issue eligibility evaluation and cron action resolution (testable, extracted from trigger_cron)
- `spawnGate.ts` - Per-issue spawn lock to prevent duplicate orchestrator launches
- `webhookHandlers.ts` - Webhook event processing logic
- `webhookSignature.ts` - GitHub webhook HMAC signature validation

### Branch Naming
```
{prefix}-issue-{issueNumber}-{slug}
```
Example: `feature-issue-456-add-user-authentication`

### Project Configuration (`.adw/` Directory)

Target repositories can provide project-specific configuration in a `.adw/` directory. When present, ADW slash commands read from these files instead of using hardcoded defaults. When the `.adw/` directory is absent, all commands fall back to backward-compatible defaults.

**Configuration Files:**

- **`.adw/commands.md`** — Maps command placeholders to actual implementations using markdown headings:
  - `## Package Manager` — e.g., `bun`, `pip`, `cargo`
  - `## Install Dependencies` — e.g., `bun install`, `pip install -r requirements.txt`
  - `## Run Linter` — e.g., `bun run lint`, `ruff check .`
  - `## Type Check` — e.g., `bunx tsc --noEmit`, `mypy .`
  - `## Additional Type Checks` — Extra type checking commands
  - `## Run Tests` — e.g., `bun run test`, `pytest`
  - `## Run Build` — e.g., `bun run build`, `cargo build`
  - `## Start Dev Server` — e.g., `bun run dev`, `python manage.py runserver`
  - `## Library Install Command` — e.g., `bun install`, `pip install`
  - `## Script Execution` — e.g., `bunx tsx`, `python`

- **`.adw/project.md`** — Describes the project structure and context:
  - `## Project Overview` — Brief description of the project, language, and framework
  - `## Relevant Files` — File paths and descriptions for planning commands
  - `## Framework Notes` — Framework-specific instructions for the ADW
  - `## Library Install Command` — How to install new libraries
  - `## Script Execution` — How to run project scripts

- **`.adw/conditional_docs.md`** — Defines conditional documentation paths and conditions for the target project's module boundaries; an entry may also carry a `Decisions:` block naming the records in `docs/adr/` that govern its module, mirrored by the doc's `## Decisions` section

- **`.adw/scenarios.md`** — BDD scenario configuration (see [BDD Scenario Configuration](#bdd-scenario-configuration) below)

**Bootstrapping:**

**Automatic regeneration:** `adwUpgrade.tsx` automatically regenerates `.adw/` when the ADW framework hash drifts — no manual intervention needed for already-bootstrapped repos.

**Manual escape hatch:** to bootstrap or force-reinitialise a target repo, invoke the `/adw_init` slash command inside a Claude Code CLI session opened against that repo:

```
/adw_init
```

The `/adw_init` command analyzes the target codebase to detect language, framework, package manager, and project conventions, then generates all three config files. It also runs `depaudit setup` in the target repo worktree and propagates `SOCKET_API_TOKEN` / `SLACK_WEBHOOK_URL` to the target repo's GitHub Actions secrets via `gh secret set`. Missing env values are logged as warnings and do not block init.

**Examples by Project Type:**

| Project Type | Package Manager | Run Tests | Start Dev Server |
|---|---|---|---|
| Node.js/Next.js | `bun` | `bun run test` | `bun run dev` |
| Python/Django | `pip` | `pytest` | `python manage.py runserver` |
| Rust | `cargo` | `cargo test` | `cargo run` |
| Go | `go` | `go test ./...` | `go run .` |

**Runtime Loading:**

The `projectConfig.ts` module loads configuration during `initializeWorkflow()`. The `ProjectConfig` object is stored in `WorkflowConfig` and available throughout the workflow. The `loadProjectConfig(targetRepoPath)` function:
1. Checks for `.adw/` directory at the target repo path
2. Parses each markdown file using heading-based section extraction
3. Returns defaults matching current hardcoded values when files are absent

### BDD Scenario Configuration

ADW supports BDD/scenario-driven testing as the primary validation mechanism. The `.adw/scenarios.md` file configures how ADW agents discover and run scenario tests.

**File: `.adw/scenarios.md`**

Three required sections:

- `## Scenario Directory` — Relative path in the target repo where scenario files live
- `## Run Scenarios by Tag` — Tool-specific command to run scenarios filtered by tag; use `{tag}` as a placeholder (substituted at runtime)
- `## Run Regression Scenarios` — Command to run all `@regression`-tagged regression scenarios

**Playwright example** (a `cli` repository that names its own Playwright tests; `adw_init` no longer writes this, and a `web` repository gets the configuration below instead):

```markdown
## Scenario Directory
tests/e2e/

## Run Scenarios by Tag
bunx playwright test --grep "@{tag}"

## Run Regression Scenarios
bunx playwright test --grep "@regression"
```

**Cucumber/Gherkin example:**

```markdown
## Scenario Directory
features/

## Run Scenarios by Tag
cucumber-js --tags "@{tag}"

## Run Regression Scenarios
cucumber-js --tags "@regression"
```

**`web` repositories — ADW's Playwright project:**

For a repository whose `## Application Type` is `web`, `adw_init` writes ADW's own configuration, whatever scenario tooling the repository already has. The repository's own e2e setup is left as it is and is not used:

```markdown
## Scenario Directory
features/

## Run Scenarios by Tag
cd features && (test -d node_modules || npm ci) && npx bddgen && npx playwright test --grep "@{tag}\b"

## Run Regression Scenarios
cd features && (test -d node_modules || npm ci) && npx bddgen && npx playwright test --grep "@regression\b"

## BDD Framework
playwright-bdd

## Step Def Directory
features/steps
```

The scenario phase takes its runner from the application type's profile (`adws/core/scenarioRunner.ts`), not from these descriptors, so a `web` repository whose `.adw/` still names another runner runs on ADW's project all the same. In `web` mode the phase:

- runs ADW's command from the worktree root: install `features/` from its lockfile when the worktree has no `node_modules`, `npx bddgen`, then `npx playwright test --grep "@<tag>\b"` (`\b` keeps `@adw-99` from selecting `@adw-992`);
- starts the dev server the repository declares through the usual lifecycle and passes `ADW_APPLICATION_URL`, the dev server's address, which `features/playwright.config.ts` reads as `use.baseURL`, next to `ADW_JUNIT_REPORT_PATH` and `ADW_PROOF_DIR`;
- gives each tag its own `ADW_PROOF_DIR` inside the proof's artifacts directory, because Playwright empties its output directory at the start of every run;
- reads step definitions from `features/steps/` (`.ts`).

The unit-test phase installs the project the same way before the static checks, since the repository's own type check or lint may cover `features/**`. The build agent writes `createBdd()` steps from `playwright-bdd` that take the `page` fixture (see `.claude/skills/implement-tdd/step-definitions.md`); the configuration takes an end-state screenshot of every scenario that uses `page`.

`cli` repositories are unchanged: the scenario phase runs `.adw/commands.md`'s command, with the step-definition directory and extensions `.adw/scenarios.md` names, and `ADW_PROOF_DIR` as before. The one difference is the extra `ADW_APPLICATION_URL` variable.

In both modes the phase starts only the dev server the repository declares: the `## Start Dev Server` of the worktree's raw `.adw/commands.md`, which is the one the baseline starts (`readDeclaredDevServer`, `adws/phases/declaredDevServer.ts`), and not the `bun run dev` that the parsed config falls back to. A server that does not start after the lifecycle's retries is a failed review (ADR-0062): no scenario runs, the phase reports the failed start with the server's output, and `runReviewRetryLoop` (`adws/phases/reviewRetryLoop.ts`) hands the builder a blocker that carries that output through the review patch loop. Each failed start uses one review attempt, up to `review_failed`; a start that follows a failed start sets the failed-review count back to zero. The baseline is unaffected: a base-branch start failure parks the issue as `base_server_down`.

**`commands.md` additions:**

The same scenario commands can also be specified in `.adw/commands.md` for use by workflow phase commands:

- `## Run Scenarios by Tag` — same `{tag}` placeholder convention
- `## Run Regression Scenarios` — runs all `@regression`-tagged scenarios

**Tagging conventions:**

- `@adw-{issueNumber}` — marks scenarios created, modified, or flagged as relevant for a specific GitHub issue (e.g., `@adw-164`)
- `@regression` — marks the Regression Suite. A scenario joins it only through the implementation issue ADW files for a Promotion Proposal closed as completed, and leaves it through the removal issue of a Regression Suite audit; the scenario agent never adds or removes the tag
- `@boundary-<name>` — names the declared Real Boundary a scenario drives, an entry under `## Real Boundaries` in `.adw/scenarios.md` (`@boundary-subprocess` in ADW's own repository); the scenario test phase fails an `@adw-{issueNumber}` scenario whose boundary tag is missing or names no declared boundary
- `@nominated` — the scenario agent's Nomination of a scenario it wrote for the issue, as a candidate for the Regression Suite: at most one per issue, and none by default
- `@nomination-declined` — a nominated scenario the owner declined; it is never nominated again

**Scenario format — always Gherkin:**

Scenario files are always Gherkin `.feature` files, regardless of the target language or BDD framework. The step-def runtime is configured per repo via `## BDD Framework` (Gherkin runners only) and step-def files live in `## Step Def Directory`. `adw_init` selects the runner and falls back to cucumber-js (flagging via `adw:unverified`) when it cannot identify one for the detected stack — it never bootstraps a runner from `scenario_writer`.

**`## BDD Framework`** — the Gherkin step-def runtime for this repo (e.g. `cucumber-js`, `behave`, `pytest-bdd`, `godog`, `cucumber-rs`, `cucumber-ruby`). Only Gherkin-based runners are valid values. Defaults to `cucumber-js` when absent.

**`## Step Def Directory`** — where step-def files are written (default: `features/step_definitions`). Varies by framework (e.g. `features/steps` for behave/pytest-bdd).
