@regression @framework-planning-commands
Feature: The planner of an issue in a target repository, such as a port that must not change behaviour, runs the framework checkout's current planning command for the issue's type, from the copies of "/feature", "/bug" and "/chore" that worktree setup puts in the worktree, even when the repository's branch tracks an older copy, and the ADW codebase's planning command tells the planner of such a port to add a behavioural equivalence step whose comparison of the old and new implementations is a validation command, without forcing the step on an issue that changes behaviour

  The framework checkout is the ADW checkout whose ".claude/commands/" worktree setup copies into a target repository's worktree.

  Background:
    Given the ADW codebase is checked out

  @surface
  Scenario Outline: The planner of a "<command>" issue that ports an existing module and says its behaviour stays the same runs the "<command>" planning command as the framework checkout has it, from the copy worktree setup put in the worktree, and is handed the issue's title and body
    Given an issue <issue> exists in the mock issue tracker
    And issue <issue> in the mock issue tracker is titled "Port decklib to a typed TypeScript package built with esbuild" and its body says "Port the hand-written JavaScript decklib v5.3 to TypeScript, module by module. Anything that uses the library should see no change."
    And the worktree for adwId "<adwId>" is initialised at branch "<adwId>"
    And a framework checkout whose planning commands "/feature", "/bug" and "/chore" each have text of their own
    And the claude-cli-stub is loaded with manifest "<manifest>"
    When worktree setup runs in the worktree for adwId "<adwId>" from that framework checkout
    And the "plan" phase of the "<orchestrator>" orchestrator runs for adwId "<adwId>"
    Then the "plan" phase run succeeded
    And the worktree for adwId "<adwId>" holds the planning commands "/feature", "/bug" and "/chore" as the framework checkout has them
    And the planner of the workflow for adwId "<adwId>" ran the "<command>" planning command as the framework checkout has it
    And the planner of the workflow for adwId "<adwId>" was handed the number of issue <issue>, its adwId and the issue's title and body

    Examples:
      | orchestrator | command  | issue  | adwId           | manifest                                                    |
      | plan         | /feature | 110401 | surface-1104-01 | test/fixtures/jsonl/manifests/surface-plan-phase.json       |
      | chore        | /chore   | 110402 | surface-1104-02 | test/fixtures/jsonl/manifests/surface-chore-plan-phase.json |
