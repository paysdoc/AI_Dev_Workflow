@adw-1211
Feature: The cron labels an issue adw:none when the classifier answers Opt-Out for it, and an Opt-Out whose label cannot be written does not cost a classification on every tick
  An Opt-Out is the classifier's answer that an issue is not to be worked.

  @adw-1211 @subprocess @boundary-subprocess
  Scenario: When the classifier answers Opt-Out for an unlabelled issue, the cron labels the issue adw:none, posts no comment on it and launches no orchestrator for it
    Given issue 121101 was opened in the target repository an hour ago with no label
    And the classifier is set to answer Opt-Out for issue 121101
    When the cron probe runs once
    Then the cron applied the label "adw:none" to issue 121101
    And the cron posted no comment on issue 121101
    And the cron launched no orchestrator

  @adw-1211 @subprocess @boundary-subprocess
  Scenario: When GitHub refuses the adw:none label, the cron sends the issue to the classifier once and not again on its later ticks in the same process
    Given issue 121102 was opened in the target repository an hour ago with no label
    And the classifier is set to answer Opt-Out for issue 121102
    And GitHub refuses every label write on issue 121102
    When the cron runs three ticks in one process
    Then the cron tried to apply the label "adw:none" to issue 121102 and GitHub refused it
    And issue 121102 was sent to the classifier exactly once
    And the cron launched no orchestrator

  @adw-1211 @subprocess @boundary-subprocess
  Scenario: Once the cron has labelled an issue adw:none, a restarted cron does not send the issue to the classifier again
    Given issue 121103 was opened in the target repository an hour ago with no label
    And the classifier is set to answer Opt-Out for issue 121103
    When the cron probe runs once
    And the cron is restarted and polls again while issue 121103 is still open, labelled as its first run left it
    Then issue 121103 was sent to the classifier before the restart and not after it
