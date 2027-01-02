@adw-1212
Feature: ADW hands the scenario agent the Parent PRD it hands the plan agent, fetched once per workflow, and hands it to no other agent
  A Parent PRD is the PRD Issue an issue was sliced from, named by the first issue reference under the issue's "## Parent PRD" heading.

  Background:
    Given an issue 121201 exists in the mock issue tracker
    And the mock issue tracker also holds issue 121202, a closed PRD Issue whose body is:
      """
      Not for ADW to implement: this Issue is a PRD.

      ## Dashboard

      The dashboard shows how many widgets the store holds.
      """
    And the claude-cli-stub is loaded with manifest "test/fixtures/jsonl/manifests/parent-prd-sdlc.json"

  @adw-1212 @subprocess @boundary-subprocess
  Scenario: The sdlc orchestrator hands the scenario agent the path of the file in the specs/ directory of the worktree that holds the body of the PRD Issue an issue names under "## Parent PRD"
    Given the body of issue 121201 is:
      """
      ## Parent PRD

      #121202

      ## What to build

      Show the widget count on the dashboard, as the Parent PRD's section "Dashboard" describes.
      """
    When the "sdlc" orchestrator is invoked with adwId "parent-prd-smoke-121201" and issue 121201
    Then the orchestrator subprocess exited 0
    And the scenario agent of the workflow for adwId "parent-prd-smoke-121201" was handed the path of a file in the specs/ directory of the workflow's worktree, and that file holds the body of issue 121202

  @adw-1212 @subprocess @boundary-subprocess
  Scenario: The sdlc orchestrator hands the plan agent and the scenario agent the same Parent PRD path and fetches the PRD Issue from the issue tracker once for both
    Given the body of issue 121201 is:
      """
      ## Parent PRD

      #121202

      ## What to build

      Show the widget count on the dashboard, as the Parent PRD's section "Dashboard" describes.
      """
    When the "sdlc" orchestrator is invoked with adwId "parent-prd-smoke-121201" and issue 121201
    Then the orchestrator subprocess exited 0
    And the plan agent and the scenario agent of the workflow for adwId "parent-prd-smoke-121201" were handed the same Parent PRD path
    And the workflow fetched issue 121202 from the mock issue tracker exactly once

  @adw-1212 @subprocess @boundary-subprocess
  Scenario: The sdlc orchestrator, working an issue whose "## Parent PRD" section names a file path instead of an issue, hands the scenario agent no Parent PRD path and posts no second warning that the Parent PRD was not delivered
    Given the body of issue 121201 is:
      """
      ## Parent PRD

      docs/prd/widget-dashboard.md

      ## What to build

      Show the widget count on the dashboard, as the Parent PRD's section "Dashboard" describes.
      """
    When the "sdlc" orchestrator is invoked with adwId "parent-prd-smoke-121201" and issue 121201
    Then the orchestrator subprocess exited 0
    And the scenario agent of the workflow for adwId "parent-prd-smoke-121201" ran and was handed no Parent PRD path
    And the workflow posted exactly one comment on issue 121201 warning that its Parent PRD was not delivered

  @adw-1212 @subprocess @boundary-subprocess
  Scenario: Of all the agents the sdlc orchestrator runs for an issue that names a Parent PRD, the alignment, build and review agents among them, only the plan agent and the scenario agent are handed its path
    Given the body of issue 121201 is:
      """
      ## Parent PRD

      #121202

      ## What to build

      Show the widget count on the dashboard, as the Parent PRD's section "Dashboard" describes.
      """
    And the prompt of every agent the workflow starts is recorded
    When the "sdlc" orchestrator is invoked with adwId "parent-prd-smoke-121201" and issue 121201
    Then the orchestrator subprocess exited 0
    And the alignment agent, the build agent, the review agent and the pull request agent of the workflow for adwId "parent-prd-smoke-121201" ran
    And the plan agent and the scenario agent were the only agents of the workflow for adwId "parent-prd-smoke-121201" handed the path of the file that holds the body of issue 121202
