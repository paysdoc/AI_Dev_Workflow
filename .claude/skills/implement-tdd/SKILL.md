---
name: implement-tdd
description: Autonomous TDD build agent. Implements a plan using red-green with BDD scenarios as RED tests. Use when the build agent should drive implementation through existing .feature files tagged with the issue number.
target: true
---

# Implement with TDD

Follow the `Instructions` to implement the `Plan` using a red-green loop, then `Report` the completed work.

## Instructions

### 1. Read the Plan

Read the plan provided as input. The plan describes the work to implement — follow its tasks and relevant files exactly. Only read the files listed in the plan's `## Relevant Files` section. Trust the plan.

### 2. Scope

Your task is the plan's steps, or the one failure you were handed, and nothing else. Code beyond it is allowed only when a plan step or an `@adw-{N}` scenario cannot pass without it. List every such addition under a `## Beyond the plan` heading, each with the step or scenario it unblocked; write "none" when there is nothing to list. Refactoring, hardening, extra tests, performance work and cleanup of code you did not write never qualify and are out of scope, whatever a coding guideline says about them.

Coding guidelines bind the lines you add or change. A pre-existing line that breaks a guideline stays as it is unless the plan names it.

### 3. Identify RED Tests

Read `.adw/scenarios.md` to find the scenario directory and the command for running scenarios by tag. Read `.adw/commands.md` for the `## Run Scenarios by Tag` command if present.

Read all `.feature` files tagged with `@adw-{issueNumber}` (where `{issueNumber}` is the issue number from the plan or current branch). These BDD scenarios are your RED tests — they define the behaviors to implement.

Read any existing step definition files to understand what infrastructure is already in place. Step definitions may depend on test harness or mock infrastructure (see **Test Harness Awareness** below). Understand what runtime support is available before writing new step definitions.

You write every step definition the issue's scenarios need; no other agent writes them, and a step left undefined fails the scenario test phase. Follow [step-definitions.md](step-definitions.md) for the runner the target uses.

If no `.feature` files tagged `@adw-{issueNumber}` exist, proceed with the plan implementation directly: the scenario loop of Step 4 applies only when BDD scenarios exist, and the plan's unit tests (Step 5) are written either way.

### 4. Red-Green Loop

**Vertical slicing only.** Do NOT write all step definitions first and then all implementation. Work one scenario at a time.

```
WRONG (horizontal):
  RED:   step1, step2, step3, step4
  GREEN: impl1, impl2, impl3, impl4

RIGHT (vertical):
  RED → GREEN: step1 → impl1
  RED → GREEN: step2 → impl2
  ...
```

For each scenario, in order:

**RED — Write or complete step definitions**
- Write the step definitions needed for this scenario (or verify they already exist), following [step-definitions.md](step-definitions.md)
- Run the scenario to verify it fails: the test must be RED before you implement
- If the scenario already passes, skip to the next one

**GREEN — Implement to pass**
- Write the minimal code needed to make this scenario pass
- Run the scenario to verify it passes: the test must be GREEN before moving on
- Do not add code beyond what this scenario requires

Repeat for every scenario tagged with `@adw-{issueNumber}`.

If a scenario cannot be made to pass and the plan does not address it, add a `// TODO: scenario <name> could not be made to pass — <reason>` comment near the relevant step definition and move on.

### 5. Unit Tests (Conditional)

Read `.github/adw.yml`. Unit tests are disabled only when it sets `unitTests` to `false` on an uncommented line; a missing file, a missing or commented-out key, or `unitTests: true` means enabled.
- If unit tests are **disabled**: skip unit tests entirely — only BDD scenarios drive the TDD loop.
- If unit tests are **enabled**: write the unit tests the plan names, and no others.

Unit tests come from the plan, not from the scenarios. A scenario gets its step definitions and no unit test of its own. Scenarios prove only the behaviour the issue shows at a Real Boundary of the target; the plan's unit tests prove the behaviour provable inside the test process and the variants and edge cases of every behaviour, and they are its only proof.

**When unit tests are enabled:** write each unit test the plan names test-first, in the vertical slice of the plan step it covers: RED, the test fails; GREEN, the minimal code the step needs makes it pass. This holds whether or not the issue has scenarios. Follow [tests.md](tests.md) for guidance on writing good unit tests. Follow [mocking.md](mocking.md) for guidance on mocking in unit tests.

### 6. Verification

Run the `@adw-{N}` scenario you are working on, the plan's validation commands, the static checks of `.adw/commands.md` once at the end, and the full test suite once at the end. Unless a plan step names the command, do not start background processes, do not poll with `sleep`, do not re-run a suite that is already green, and do not run stress, fuzz, mutation or benchmark runs. The unit-test, scenario and review phases run every suite again after you.

### 7. Test Harness Awareness

Do NOT classify any scenario as "ungeneratable." The following mock infrastructure is available for step definitions that need runtime support:

- **Mock GitHub API server** (`test/mocks/github-api-server.ts`) — for scenarios involving GitHub API calls
- **Claude CLI stub** (`test/mocks/claude-cli-stub.ts`) — for scenarios involving Claude Code CLI interactions
- **Git remote mock** (`test/mocks/git-remote-mock.ts`) — for scenarios involving git remote operations
- **Fixture repo setup** (`test/fixtures/cli-tool/`) — for scenarios needing a real git-initialized working directory
- **Test harness** (`test/mocks/test-harness.ts`) — orchestrates all mock infrastructure

If the target repo does not have these paths, use whatever test infrastructure is available in that repo. The key principle: runtime-dependent scenarios are implementable — they just require appropriate mock setup in step definitions.

### 8. Design Guidance

- See [interface-design.md](interface-design.md) for designing testable interfaces
- See [deep-modules.md](deep-modules.md) for hiding complexity behind small interfaces
- See [mocking.md](mocking.md) for when and how to mock at system boundaries
- See [tests.md](tests.md) for good vs. bad test examples
- See [step-definitions.md](step-definitions.md) for writing steps for the target's scenario runner

### 9. Hermetic Test Mode (Definition of Done)

For apps exercised by UI/browser BDD scenarios, creating and maintaining the app's **hermetic test mode** is part of "done" — not an afterthought left to the resolve loop:

- **Test-mode switch** — a deterministic way for scenarios to activate test mode (env var, flag, or a route like `/__test-mode`). Document it in `.adw/commands.md` or a `README` section.
- **Stubbed externals** — all external service calls (APIs, databases, queues) are replaced with in-process stubs or fixtures in test mode; no real network calls.
- **Seeded/deterministic data** — the data layer uses a fixed seed or fixture state that scenarios can rely on for consistent assertions.
- **Deterministic clock** — frozen or injectable time so date/time assertions are stable across runs.

Scenarios drive the browser; the app owns hermeticity. If the plan involves UI/browser BDD and the app does not yet have a test mode, add one as part of the build phase — do not wait for the resolve loop to discover the gap.

## Documentation

Write no documentation file. What the code cannot say goes in a comment, under the comment rule of the coding guidelines. Update a `README.md` in the same change only when the change alters something that README already states (setup, commands, configuration, user-visible behaviour): edit the existing text in place and never add a section for a single change. Never write to `docs/adr/`.

## Plan

$ARGUMENTS

## Report

- If every step of the plan is done and the plan's validation commands pass, the first line of your final message is this line, exactly, on a line of its own, and nothing else is on that line:

  BUILD_COMPLETE

- Otherwise the first line of your final message is `## Not done`, followed by each step not done and why, and the line above appears nowhere in your message.
- Then `## Beyond the plan` (see Scope), as a list or the word "none". Append the same `## Beyond the plan` section to the end of the plan file in the worktree (the `## Plan` input names it under `## Metadata`; it is the file the reviewer reads as `specFile`), so the reviewer finds it there.
- Summarize the work completed in a concise bullet point list
- For each scenario: note whether RED→GREEN succeeded or if issues were flagged
- Report the files and total lines changed with `git diff --stat`
