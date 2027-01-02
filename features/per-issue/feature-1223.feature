@adw-1223
Feature: ADW closes a PRD Issue when the last open Issue that names it as its Parent PRD closes
  A PRD Issue is labelled adw:none; an Issue sliced from it names it under the heading "## Parent PRD".

  @adw-1223 @subprocess @boundary-subprocess
  Scenario: When the last open Issue that names an open PRD Issue as its Parent PRD closes, the webhook server closes the PRD Issue with one comment line naming the Issue that closed
    Given the PRD Issue 122301 is open in the target repository, labelled "adw:none"
    And issue 122302, which names "#122301" under "## Parent PRD", is closed in the target repository
    And issue 122303, which names "#122301" under "## Parent PRD", is closed in the target repository
    When the webhook server receives the issues.closed delivery of issue 122303 from the target repository "acme/widgets"
    Then the webhook server closed issue 122301
    And the webhook server posted exactly one comment on issue 122301, a single line naming issue 122303

  @adw-1223 @subprocess @boundary-subprocess
  Scenario: The webhook server leaves a PRD Issue open, with no comment, while another open Issue names it as its Parent PRD, in the form owner/repo#N of the same repository
    Given the PRD Issue 122301 is open in the target repository, labelled "adw:none"
    And issue 122302, which names "acme/widgets#122301" under "## Parent PRD", is open in the target repository
    And issue 122303, which names "#122301" under "## Parent PRD", is closed in the target repository
    When the webhook server receives the issues.closed delivery of issue 122303 from the target repository "acme/widgets"
    Then the webhook server fetched issue 122301
    And the webhook server neither closed issue 122301 nor commented on it

  @adw-1223 @subprocess @boundary-subprocess
  Scenario: The webhook server neither closes nor comments on an open Issue that lacks the label adw:none, though the last open Issue that names it as its Parent PRD closes
    Given issue 122304 is open in the target repository, labelled "adw:feature"
    And issue 122303, which names "#122304" under "## Parent PRD", is closed in the target repository
    When the webhook server receives the issues.closed delivery of issue 122303 from the target repository "acme/widgets"
    Then the webhook server fetched issue 122304
    And the webhook server neither closed issue 122304 nor commented on it

  @adw-1223 @subprocess @boundary-subprocess
  Scenario: The webhook server neither closes again nor comments on a PRD Issue that is already closed when the last open Issue that names it as its Parent PRD closes
    Given the PRD Issue 122301 is closed in the target repository, labelled "adw:none"
    And issue 122303, which names "#122301" under "## Parent PRD", is closed in the target repository
    When the webhook server receives the issues.closed delivery of issue 122303 from the target repository "acme/widgets"
    Then the webhook server fetched issue 122301
    And the webhook server neither closed issue 122301 nor commented on it

  @adw-1223 @subprocess @boundary-subprocess
  Scenario: When the Parent PRD that a closed Issue names cannot be fetched, the webhook server logs the failure and still removes the closed Issue's worktree and launches the workflow of the Issue it blocked
    Given the target repository holds no issue 122305
    And issue 122303, which names "#122305" under "## Parent PRD", is closed in the target repository
    And the target repository's workspace holds a worktree of issue 122303
    And issue 122306 is open in the target repository, labelled "adw:feature", with the body:
      """
      ## Blocked by

      - Blocked by #122303
      """
    When the webhook server receives the issues.closed delivery of issue 122303 from the target repository "acme/widgets"
    Then the webhook server logged that it could not fetch issue 122305
    And the target repository's workspace holds no worktree of issue 122303
    And the "sdlc" orchestrator was launched for issue 122306
