@adw-1210
Feature: ADW hands the plan agent the Parent PRD an issue names, and warns on the issue when the Parent PRD it names is not delivered
  A Parent PRD is the PRD Issue an issue was sliced from, named by the first issue reference under the issue's "## Parent PRD" heading.

  @adw-1210 @subprocess @boundary-subprocess @nominated
  Scenario: The plan orchestrator writes the body of the closed PRD Issue that an issue names under "## Parent PRD" to a file in the specs/ directory of the worktree and hands the plan agent that file's path
    Given an issue 121001 exists in the mock issue tracker
    And the body of issue 121001 is:
      """
      ## Parent PRD

      #121002

      ## What to build

      Show the widget count on the dashboard, as the Parent PRD's section "Dashboard" describes.
      """
    And the mock issue tracker also holds issue 121002, a closed PRD Issue whose body is:
      """
      Not for ADW to implement: this Issue is a PRD.

      ## Dashboard

      The dashboard shows how many widgets the store holds.
      """
    And the claude-cli-stub is loaded with manifest "test/fixtures/jsonl/manifests/parent-prd-plan.json"
    When the "plan" orchestrator is invoked with adwId "parent-prd-smoke-121001" and issue 121001
    Then the orchestrator subprocess exited 0
    And the plan agent of the workflow for adwId "parent-prd-smoke-121001" was handed the path of a file in the specs/ directory of the workflow's worktree, and that file holds the body of issue 121002

  @adw-1210 @subprocess @boundary-subprocess
  Scenario: The plan orchestrator, working an issue whose "## Parent PRD" section names a file path instead of an issue, posts one warning on the issue that its Parent PRD was not delivered and still completes the workflow
    Given an issue 121003 exists in the mock issue tracker
    And the body of issue 121003 is:
      """
      ## Parent PRD

      docs/prd/widget-dashboard.md

      ## What to build

      Show the widget count on the dashboard, as the Parent PRD's section "Dashboard" describes.
      """
    And the claude-cli-stub is loaded with manifest "test/fixtures/jsonl/manifests/parent-prd-plan.json"
    When the "plan" orchestrator is invoked with adwId "parent-prd-smoke-121003" and issue 121003
    Then the orchestrator subprocess exited 0
    And the state file for adwId "parent-prd-smoke-121003" records workflowStage "completed"
    And the workflow posted exactly one comment on issue 121003 warning that its Parent PRD was not delivered

  @adw-1210 @subprocess @boundary-subprocess
  Scenario: The plan orchestrator, working an issue with no "## Parent PRD" section, fetches no other issue and posts no Parent PRD warning on the issue
    Given an issue 121004 exists in the mock issue tracker
    And the body of issue 121004 is:
      """
      ## What to build

      Show the widget count on the dashboard.
      """
    And the claude-cli-stub is loaded with manifest "test/fixtures/jsonl/manifests/parent-prd-plan.json"
    When the "plan" orchestrator is invoked with adwId "parent-prd-smoke-121004" and issue 121004
    Then the orchestrator subprocess exited 0
    And the state file for adwId "parent-prd-smoke-121004" records workflowStage "completed"
    And the workflow fetched no issue other than issue 121004 from the mock issue tracker
    And the workflow posted no comment on issue 121004 warning that its Parent PRD was not delivered
