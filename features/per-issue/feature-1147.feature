@adw-1147
Feature: The Regression Suite audit files an audit issue the owner decides, and only closing it as completed files the chore that removes the unticked regression scenarios
  An audit issue lists each regression scenario with a checkbox, in the Promotion Proposal format; a ticked scenario is kept.

  @adw-1147 @subprocess @boundary-subprocess
  Scenario: The owner runs the Regression Suite audit command for the target repository, and it files one audit issue labelled adw:none that lists each regression scenario with its execution level, its covering unit test and its recommendation, with the scenario recommended to keep ticked in advance
    Given the target repository's scenario configuration names the BDD framework "cucumber-js", the per-issue scenario directory "features/per-issue/" and the step definition directory "features/step_definitions"
    And the target repository's scenario configuration names the regression scenario directory "features/regression/" and the Vocabulary Registry "features/regression/vocabulary.md"
    And the target repository's scenario configuration declares the Real Boundary "cli"
    And the target repository's Regression Suite holds the scenario "An order is placed" in "features/regression/orders.feature"
    And the target repository's Regression Suite holds the scenario "An invoice total is computed" in "features/regression/invoices.feature"
    And the audit agent finds that "An order is placed" drives the Real Boundary "cli", that no unit test covers it, and recommends keeping it
    And the audit agent finds that "An invoice total is computed" runs in-process, that the unit test "test/invoices.test.js" covers it, and recommends removing it
    When the owner runs the Regression Suite audit command for the target repository
    Then the Regression Suite audit command filed exactly one issue in the target repository
    And that audit issue carries the label "adw:none"
    And that audit issue lists "An order is placed" with a ticked checkbox, as driving the Real Boundary "cli", covered by no unit test and recommended to keep
    And that audit issue lists "An invoice total is computed" with an unticked checkbox, as running in-process, covered by the unit test "test/invoices.test.js" and recommended to remove

  @adw-1147 @subprocess @boundary-subprocess
  Scenario: The owner unticks one scenario the Regression Suite audit recommended keeping and closes the audit issue as completed, and the cron's decision pass files one chore issue that removes both unticked scenarios, with the step definitions they leave unused, and prunes the vocabulary
    Given the target repository's scenario configuration names the BDD framework "cucumber-js", the per-issue scenario directory "features/per-issue/" and the step definition directory "features/step_definitions"
    And the target repository's scenario configuration names the regression scenario directory "features/regression/" and the Vocabulary Registry "features/regression/vocabulary.md"
    And the target repository's Regression Suite holds the scenario "An order is placed" in "features/regression/orders.feature"
    And the target repository's Regression Suite holds the scenario "An order is cancelled" in "features/regression/orders.feature"
    And the target repository's Regression Suite holds the scenario "An invoice total is computed" in "features/regression/invoices.feature"
    And the audit agent recommends keeping "An order is placed" and "An order is cancelled" and removing "An invoice total is computed"
    When the owner runs the Regression Suite audit command for the target repository
    And the owner unticks "An order is cancelled" in the audit issue and closes it as completed
    And the cron runs with its Promotion Proposal decision pass due
    Then the cron filed exactly one chore issue for the audit in the target repository
    And that chore issue names the regression scenarios "An order is cancelled" and "An invoice total is computed" for removal
    And that chore issue does not name the regression scenario "An order is placed"
    And that chore issue asks for the step definitions the removal leaves unused to be deleted and for the vocabulary to be pruned to the phrases still in use

  @adw-1147 @subprocess @boundary-subprocess
  Scenario: The cron's decision pass files nothing and deletes nothing for an audit issue left open for 31 days, leaving it open, and still files nothing and deletes nothing once the owner closes it as not planned
    Given the target repository's scenario configuration names the BDD framework "cucumber-js", the per-issue scenario directory "features/per-issue/" and the step definition directory "features/step_definitions"
    And the target repository's scenario configuration names the regression scenario directory "features/regression/" and the Vocabulary Registry "features/regression/vocabulary.md"
    And the target repository's Regression Suite holds the scenario "An order is placed" in "features/regression/orders.feature"
    And the target repository's Regression Suite holds the scenario "An invoice total is computed" in "features/regression/invoices.feature"
    And the audit issue the Regression Suite audit command filed for the target repository 31 days ago is still open, with "An order is placed" ticked and "An invoice total is computed" unticked
    When the cron runs with its Promotion Proposal decision pass due
    Then the cron filed no issue in the target repository
    And the cron left the audit issue open
    And the cron left the target repository's default branch unchanged
    When the owner closes the audit issue as not planned
    And the cron runs with its Promotion Proposal decision pass due
    Then the cron filed no issue in the target repository
    And the cron left the target repository's default branch unchanged
