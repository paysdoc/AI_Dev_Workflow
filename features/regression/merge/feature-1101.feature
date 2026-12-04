@regression @post-merge-scenario-rerun
Feature: Before adwMerge merges a pull request whose branch does not hold the tip of the base branch, it merges the base branch in, pushes, and re-runs "@regression" and the issue's scenarios on the result; it merges only once both pass, and otherwise parks the workflow as "human_gated" for "post_merge_bdd_red" with a comment saying why, from where "## Retry" resumes the same workflow

  The suites are "@regression" and "@adw-<issue>", re-run by the scenario proof runner in the workflow's worktree.

  Background:
    Given the ADW codebase is checked out

  Scenario: When a commit that conflicts with the branch lands on "dev" after the suites were re-run and before GitHub merges, "/resolve_conflict" resolves it, and both suites are re-run on the resolved merge before GitHub is asked again
    Given the workflow "rerun1101-raced" for issue 110105 is at "awaiting_merge" with pull request 110105 open from the branch "feature-issue-110105" into "dev"
    And "dev" on origin holds these commits that the branch "feature-issue-110105" does not:
      | commit            | conflicts with the branch in |
      | Add the changelog | no file                      |
    And the "/resolve_conflict" agent, if it is run, resolves the conflict in "src/shared.ts" with a merge commit
    And the repository runs its scenarios by tag with a stand-in that records each run
    And the branch "feature-issue-110105" holds these scenarios, which pass on the branch alone and end as follows on the branch merged with "dev":
      | tag         | scenario                          | result |
      | @regression | Orders are accepted               | passes |
      | @adw-110105 | Orders over the limit are refused | passes |
    And the commit "Change the shared constant on dev", which conflicts with the branch in "src/shared.ts", lands on "dev" on origin as adwMerge first asks GitHub to merge pull request 110105
    And GitHub refuses the first call to merge pull request 110105 with "GraphQL: Pull Request has merge conflicts (mergePullRequest)" and merges it when asked again
    When adwMerge runs for the workflow "rerun1101-raced"
    Then the state file for adwId "rerun1101-raced" records workflowStage "completed"
    And the branch "feature-issue-110105" on origin holds the tip of "dev"
    And the scenario runner ran "@regression" and "@adw-110105" twice each, the second time on the commit that the branch "feature-issue-110105" holds on origin
    And the mock GitHub API recorded a merge of PR 110105

  @subprocess
  Scenario: "## Retry" on a workflow that adwMerge parked for "post_merge_bdd_red" resumes it under the same adwId, and the resumed SDLC run fixes the scenario that fails on the branch merged with "main", reviews again and ends at "awaiting_merge", without planning, building or opening a pull request a second time
    Given the claude-cli-stub is loaded with manifest "test/fixtures/jsonl/manifests/adw-sdlc-post-merge-retry.json"
    And an issue 110110 exists in the mock issue tracker
    And the target repository's workspace runs its scenarios by tag with a stand-in that records each run
    And the stand-in fails the scenario "Orders over the limit are refused" with the error "expected status 422, got 201" on any checkout that holds both the workflow's build and the commit "Raise the order limit" from "main", until the scenario fix agent's fix is in it
    When the "sdlc" orchestrator is invoked with adwId "post-merge-smoke-110110" and issue 110110
    Then the state file for adwId "post-merge-smoke-110110" records workflowStage "awaiting_merge"
    When the commit "Raise the order limit" lands on "main" in the target repository's workspace
    And the "merge" orchestrator is invoked with adwId "post-merge-smoke-110110" and issue 110110
    Then the state file for adwId "post-merge-smoke-110110" records workflowStage "human_gated"
    And the state file for adwId "post-merge-smoke-110110" records the park reason "post_merge_bdd_red"
    And the mock GitHub API recorded exactly 1 comment on issue 110110 containing the text "ADW Parked"
    When a human comments "## Retry" on issue 110110 in the mock issue tracker
    And the cron probe runs once
    Then the state file for adwId "post-merge-smoke-110110" records workflowStage "phase_timeout"
    When the "sdlc" orchestrator is invoked with adwId "post-merge-smoke-110110" and issue 110110
    Then the orchestrator subprocess exited 0
    And the state file for adwId "post-merge-smoke-110110" records workflowStage "awaiting_merge"
    And the mock GitHub API recorded a comment containing the text "## :arrows_counterclockwise: ADW Workflow Resuming"
    And the mock GitHub API recorded exactly 1 comment on issue 110110 containing the text "## :pencil: Building Implementation Plan"
    And the mock GitHub API recorded exactly 1 comment on issue 110110 containing the text "## :hammer_and_wrench: Running Build"
    And the mock GitHub API recorded exactly 1 PR creation for issue 110110
    And the mock GitHub API recorded exactly 2 comments on issue 110110 containing the text "## :white_check_mark: Review Passed"
    And the scenario fix agent was started once
    And the stand-in last ran the scenarios on a checkout that holds the workflow's build, the commit "Raise the order limit" from "main" and the scenario fix agent's fix
    And the mock harness recorded zero PR-merge calls
