@adw-1168
Feature: The cron runs every gated pass of a cadence cycle's tick, even when an earlier step of that tick outlasts the cron's poll interval
  A gated pass runs only in the tick of its cadence cycle: a cycle whose number is a multiple of the pass's cadence.

  @adw-1168 @subprocess @boundary-subprocess
  Scenario: On its first cadence cycle, whose Per-Issue Sweep outlasts the cron's poll interval, the cron still runs both decision passes and the docs-index sweep in that tick, and files the removal chore of the Regression Suite audit the owner closed as completed
    Given the target repository's scenario configuration names the BDD framework "cucumber-js", the per-issue scenario directory "features/per-issue/" and the step definition directory "features/step_definitions"
    And the target repository's scenario configuration names the regression scenario directory "features/regression/" and the Vocabulary Registry "features/regression/vocabulary.md"
    And the target repository's Regression Suite holds the scenario "An order is placed" in "features/regression/orders.feature"
    And the target repository's Regression Suite holds the scenario "An invoice total is computed" in "features/regression/invoices.feature"
    And the owner closed as completed the audit issue the Regression Suite audit command filed for the target repository, with "An order is placed" ticked and "An invoice total is computed" unticked
    And the target repository's scenario dry run, which the cron's Per-Issue Sweep runs, takes longer than the cron's poll interval
    When the cron runs with its Per-Issue Sweep, both decision passes and its docs-index sweep on a cadence of 2 cycles, until the tick of its first cadence cycle has finished
    Then the Promotion Proposal decision pass, the Regression Suite audit decision pass and the docs-index sweep each ran in that tick after its Per-Issue Sweep had finished
    And the cron filed exactly one chore issue for the audit in the target repository
