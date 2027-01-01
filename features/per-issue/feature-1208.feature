@adw-1208
Feature: The classifier can answer Opt-Out; ADW then starts nothing for the issue, and a classification label still wins
  An Opt-Out is the classifier's answer that an issue is not to be worked.

  @adw-1208 @subprocess @boundary-subprocess @nominated
  Scenario: On the issues.opened delivery of an issue the classifier answers Opt-Out for, the webhook server labels the issue adw:none, posts no comment on it and launches no orchestrator for it
    Given issue 120801 was opened in the target repository with no label
    And the classifier is set to answer Opt-Out for issue 120801
    When the webhook server receives the issues.opened delivery of issue 120801 from the target repository
    Then the webhook server applied the label "adw:none" to issue 120801
    And the webhook server posted no comment on issue 120801
    And the webhook server launched no orchestrator for issue 120801

  @adw-1208 @subprocess @boundary-subprocess
  Scenario: The cron launches no orchestrator for an unlabelled issue the classifier answers Opt-Out for
    Given issue 120802 was opened in the target repository an hour ago with no label
    And the classifier is set to answer Opt-Out for issue 120802
    When the cron probe runs once
    Then issue 120802 was sent to the classifier
    And the cron launched no orchestrator

  @adw-1208 @subprocess @boundary-subprocess
  Scenario: The cron launches the orchestrator of an issue labelled adw:chore without sending the issue to the classifier, though the classifier is set to answer Opt-Out for it
    Given issue 120803 was opened in the target repository an hour ago with the label "adw:chore"
    And the classifier is set to answer Opt-Out for issue 120803
    When the cron probe runs once
    Then the "chore" orchestrator was launched for issue 120803
    And issue 120803 was not sent to the classifier
