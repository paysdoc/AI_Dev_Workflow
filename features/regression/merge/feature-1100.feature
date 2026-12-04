@regression @stale-merge-retry
Feature: When GitHub refuses to merge a pull request whose branch the local merge check finds clean, adwMerge treats the refusal as stale and asks again after 3, 6, 12 and 24 seconds without running "/resolve_conflict"; a branch the check finds in conflict still goes through "/resolve_conflict"; the "ADW Merge Blocked" comment says what was tried; and adwMerge saves its output in "logs/<adwId>/merge.log"

  The local merge check is "git merge-tree --write-tree origin/<base> HEAD", run in the workflow's worktree after a fresh fetch of the base branch.

  Background:
    Given the ADW codebase is checked out

  Scenario Outline: After "/resolve_conflict" resolves real conflicts and ADW pushes the merge commit, GitHub's stale refusal "<error>" of the first merge call is retried after 3 seconds without running "/resolve_conflict" again, and the second merge call merges the pull request
    Given the workflow "<adwId>" for issue <issue> is awaiting the merge of pull request <issue> from the branch "feature-issue-<issue>" into "dev"
    And the branch "feature-issue-<issue>" conflicts with "dev" on origin
    And the "/resolve_conflict" agent resolves the conflicts with a merge commit
    And GitHub answers the calls to merge pull request <issue> in this order:
      | merge call | GitHub answers |
      | 1          | <error>        |
      | 2          | merged         |
    When the merge orchestrator runs the workflow "<adwId>"
    Then the state file for adwId "<adwId>" records workflowStage "completed"
    And the "/resolve_conflict" agent ran once
    And the branch "feature-issue-<issue>" on origin holds the merge commit the "/resolve_conflict" agent made
    And GitHub was asked 2 times to merge pull request <issue>
    And ADW waited before the later merge calls of pull request <issue> as follows:
      | merge call | wait before it |
      | 2          | 3 seconds      |

    Examples:
      | adwId                      | issue  | error                                                                                 |
      | merge1100-pushed-modified  | 110004 | GraphQL: Base branch was modified. Review and try the merge again. (mergePullRequest) |
      | merge1100-pushed-conflicts | 110005 | GraphQL: Pull Request has merge conflicts (mergePullRequest)                          |

  @subprocess
  Scenario: The merge orchestrator saves its output in "logs/<adwId>/merge.log": after it merges a still-open pull request, the log holds every line it printed about the pull request, a timestamped "Auto-merge attempt" line among them
    Given an issue 110010 exists in the mock issue tracker
    And a workflow for adwId "surface-1100-10" is awaiting merge of PR 110010 from branch "surface-1100-10"
    When the "merge" orchestrator is invoked with adwId "surface-1100-10" and issue 110010
    Then the orchestrator subprocess exited 0
    And the mock GitHub API recorded a merge of PR 110010
    And the merge log "logs/surface-1100-10/merge.log" holds every line the orchestrator subprocess printed about PR #110010
    And the merge log "logs/surface-1100-10/merge.log" holds a timestamped "Auto-merge attempt" line for PR #110010
