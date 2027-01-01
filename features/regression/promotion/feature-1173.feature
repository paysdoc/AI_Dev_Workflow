@regression @audit-decision-webhook
Feature: The webhook acts on the owner's decision on a Regression Suite audit as soon as the owner closes it

  A delivery is the event GitHub posts to the running webhook server. The owner decides a Regression Suite audit by closing it; only scenarios left unticked when it is closed as completed are removed.

  Background:
    Given the ADW codebase is checked out

  @subprocess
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
