@adw-1209
Feature: The cron never defers an issue on its Parent PRD
  A PRD Issue is labelled adw:none and stays open until the issues sliced from it are done.

  @adw-1209 @subprocess @boundary-subprocess @nominated
  Scenario: The cron launches the workflow of an issue whose only issue reference is its open Parent PRD, without asking the LLM dependency extractor
    Given the PRD Issue 120900 is open in the target repository, labelled "adw:none"
    And issue 120901 is open in the target repository, labelled "adw:feature", with the body:
      """
      ## Parent PRD

      #120900

      ## Blocked by

      None - can start immediately
      """
    And the LLM dependency extractor reads the PRD Issue 120900 as a blocker of every issue it is asked about
    When the cron runs its first tick against the target repository
    Then the "sdlc" orchestrator was launched for issue 120901
    And the cron never asked the LLM dependency extractor

  @adw-1209 @subprocess @boundary-subprocess
  Scenario: The cron defers an issue on the open issue under its Blocked by heading alone, not on its open Parent PRD
    Given the PRD Issue 120900 is open in the target repository, labelled "adw:none"
    And issue 120902 is open in the target repository, labelled "adw:none"
    And issue 120901 is open in the target repository, labelled "adw:feature", with the body:
      """
      ## Parent PRD

      #120900

      ## Blocked by

      - Blocked by #120902
      """
    And the LLM dependency extractor reads the PRD Issue 120900 as a blocker of every issue it is asked about
    When the cron runs its first tick against the target repository
    Then the cron launched no orchestrator for issue 120901
    And the cron deferred issue 120901 on its open dependency 120902 alone, not on its Parent PRD 120900

  @adw-1209 @subprocess @boundary-subprocess
  Scenario: The cron launches the workflow of an issue whose Parent PRD section says the issue requires, and comes after, its open PRD Issue
    Given the PRD Issue 120900 is open in the target repository, labelled "adw:none"
    And issue 120901 is open in the target repository, labelled "adw:feature", with the body:
      """
      ## Parent PRD

      This slice requires, and comes after, #120900

      ## Blocked by

      None - can start immediately
      """
    When the cron runs its first tick against the target repository
    Then the "sdlc" orchestrator was launched for issue 120901
