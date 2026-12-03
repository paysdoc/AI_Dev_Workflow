@adw-1172
Feature: The cron runs both decision passes in the first tick after it starts, not a day later
  The decision passes act on the Promotion Proposals and Regression Suite audits the owner has decided.

  @adw-1172 @subprocess @boundary-subprocess
  Scenario: Right after it starts, the cron runs both decision passes in its first tick instead of a day later, filing the removal chore of the Regression Suite audit the owner closed as completed, while its Per-Issue Sweep, docs-index sweep and Promotion Proposal pass wait for their cadence
    Given the target repository's scenario configuration names the BDD framework "cucumber-js", the per-issue scenario directory "features/per-issue/" and the step definition directory "features/step_definitions"
    And the target repository's scenario configuration names the regression scenario directory "features/regression/" and the Vocabulary Registry "features/regression/vocabulary.md"
    And the target repository's Regression Suite holds the scenario "An order is placed" in "features/regression/orders.feature"
    And the target repository's Regression Suite holds the scenario "An invoice total is computed" in "features/regression/invoices.feature"
    And the owner closed as completed the audit issue the Regression Suite audit command filed for the target repository, with "An order is placed" ticked and "An invoice total is computed" unticked
    When the cron starts with both decision passes, its Per-Issue Sweep, its docs-index sweep and its Promotion Proposal pass on their daily cadence of 4320 cycles, and runs until its first tick has polled
    Then the Promotion Proposal decision pass and the Regression Suite audit decision pass each ran in the cron's first tick
    And the cron filed exactly one chore issue for the audit in the target repository
    And the cron's first tick ran neither its Per-Issue Sweep, its docs-index sweep nor its Promotion Proposal pass
