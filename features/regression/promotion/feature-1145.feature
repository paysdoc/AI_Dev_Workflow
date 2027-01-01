@regression @promotion-proposal-opt-out
Feature: The cron files its weekly Promotion Proposal as an issue ADW does not work

  A Promotion Proposal is an issue ADW does not work, offering each nominated Per-Issue Scenario with a checkbox the owner ticks to promote it.

  Background:
    Given the ADW codebase is checked out

  @subprocess
  Scenario: The cron files the weekly Promotion Proposal labelled adw:none and as a Promotion Proposal, and launches no orchestrator for it on a later poll, once it is past the cron's grace period
    Given the target repository's scenario configuration names the BDD framework "cucumber-js", the per-issue scenario directory "features/per-issue/" and the step definition directory "features/step_definitions"
    And the target repository holds the Per-Issue Scenario "features/per-issue/feature-114505.feature" of issue 114505, whose pull request merged 3 days ago, with the nominated scenario "A payment is captured"
    And the promotion analysis agent writes for each candidate why it qualifies and how it fits the existing Regression Suite, including overlap with scenarios already there
    When the cron runs with its weekly Promotion Proposal pass due
    And the cron polls again while the proposal its first run filed is still open and older than the cron's grace period
    Then the cron filed exactly one Promotion Proposal in the target repository
    And that proposal carries the label "adw:none" and the Promotion Proposal label
    And the cron launched no orchestrator
