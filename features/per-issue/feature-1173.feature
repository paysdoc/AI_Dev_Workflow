@adw-1173
Feature: The webhook acts on the owner's decision on a Regression Suite audit or a Promotion Proposal as soon as the owner closes it
  A delivery is the event GitHub posts to the running webhook server.

  @adw-1173 @subprocess @boundary-subprocess @nominated
  Scenario: The webhook server files the removal chore of the Regression Suite audit the owner closed as completed as soon as it receives the audit's issues.closed delivery, and the cron's audit decision pass run right after it files no second one
    Given the target repository's scenario configuration names the BDD framework "cucumber-js", the per-issue scenario directory "features/per-issue/" and the step definition directory "features/step_definitions"
    And the target repository's scenario configuration names the regression scenario directory "features/regression/" and the Vocabulary Registry "features/regression/vocabulary.md"
    And the target repository's Regression Suite holds the scenario "An order is placed" in "features/regression/orders.feature"
    And the target repository's Regression Suite holds the scenario "An invoice total is computed" in "features/regression/invoices.feature"
    And the owner closed as completed the audit issue the Regression Suite audit command filed for the target repository, with "An order is placed" ticked and "An invoice total is computed" unticked
    When the webhook server receives the issues.closed delivery of that audit issue, labelled "regression-audit", from the target repository
    Then the webhook filed exactly one chore issue for the audit in the target repository, naming the regression scenario "An invoice total is computed" for removal
    When the cron runs with its Regression Suite audit decision pass due
    Then exactly one chore issue for the audit has been filed in the target repository, the one the webhook filed

  @adw-1173 @subprocess @boundary-subprocess
  Scenario: The webhook server files the implementation issue of the Promotion Proposal the owner closed as completed as soon as it receives the proposal's issues.closed delivery
    Given the target repository's scenario configuration names the BDD framework "cucumber-js", the per-issue scenario directory "features/per-issue/" and the step definition directory "features/step_definitions"
    And the target repository holds the Per-Issue Scenario "features/per-issue/feature-117301.feature" of issue 117301, whose pull request merged 10 days ago, with the nominated scenario "An order is refunded"
    And the owner closed as completed the Promotion Proposal offering that scenario, with "An order is refunded" ticked
    When the webhook server receives the issues.closed delivery of that Promotion Proposal, labelled "promotion-proposal", from the target repository
    Then the webhook filed exactly one implementation issue in the target repository, naming the scenario "An order is refunded" of issue 117301

  @adw-1173 @subprocess @boundary-subprocess
  Scenario: The webhook server files no issue on the issues.closed delivery of an issue labelled neither regression-audit nor promotion-proposal, though a Regression Suite audit and a Promotion Proposal the owner closed as completed have not been acted on yet
    Given the target repository's scenario configuration names the BDD framework "cucumber-js", the per-issue scenario directory "features/per-issue/" and the step definition directory "features/step_definitions"
    And the target repository's scenario configuration names the regression scenario directory "features/regression/" and the Vocabulary Registry "features/regression/vocabulary.md"
    And the target repository's Regression Suite holds the scenario "An order is placed" in "features/regression/orders.feature"
    And the target repository's Regression Suite holds the scenario "An invoice total is computed" in "features/regression/invoices.feature"
    And the owner closed as completed the audit issue the Regression Suite audit command filed for the target repository, with "An order is placed" ticked and "An invoice total is computed" unticked
    And the target repository holds the Per-Issue Scenario "features/per-issue/feature-117302.feature" of issue 117302, whose pull request merged 10 days ago, with the nominated scenario "A refund is approved"
    And the owner closed as completed the Promotion Proposal offering that scenario, with "A refund is approved" ticked
    And the owner closed as completed issue 117303 of the target repository
    When the webhook server receives the issues.closed delivery of issue 117303, labelled "adw:feature", from the target repository
    Then the webhook filed no issue in the target repository
