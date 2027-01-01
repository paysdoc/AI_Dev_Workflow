@regression @promotion-decision-once
Feature: The cron's decision pass acts once on a Promotion Proposal the owner decided, across cron restarts

  The owner decides a Promotion Proposal by closing it; only candidates ticked when it is closed as completed are approved.

  Background:
    Given the ADW codebase is checked out

  @subprocess
  Scenario: The cron acts once on a Promotion Proposal the owner closed as completed: restarted and run again, its decision pass files no second implementation issue and opens no second sweep pull request
    Given the target repository's scenario configuration names the BDD framework "cucumber-js", the per-issue scenario directory "features/per-issue/" and the step definition directory "features/step_definitions"
    And the target repository holds the Per-Issue Scenario "features/per-issue/feature-114611.feature" of issue 114611, whose pull request merged 10 days ago, with the nominated scenario "A voucher is redeemed"
    And the target repository holds the Per-Issue Scenario "features/per-issue/feature-114612.feature" of issue 114612, whose pull request merged 10 days ago, with the nominated scenario "A voucher expires"
    And the owner closed as completed the Promotion Proposal offering those two scenarios, with "A voucher is redeemed" ticked
    When the cron runs with its Promotion Proposal decision pass due
    And the cron is restarted and runs again with its Promotion Proposal decision pass due
    Then the cron filed exactly one implementation issue in the target repository
    And that implementation issue names the scenario "A voucher is redeemed" of issue 114611
    And the cron opened exactly one sweep pull request in the target repository
    And the cron's merged sweep pull request replaced "@nominated" with "@nomination-declined" on the scenario "A voucher expires" of issue 114612
    And the cron commented on that Promotion Proposal exactly once
