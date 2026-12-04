@regression @kotlincm-descriptors
Feature: "adw_init" is run again on a hand-set "mobile:kotlincm", and the Kotlin and Gradle descriptors it writes for it let a bootstrap issue through the baseline and the scenario phase, run each scenario tag through the ":scenarios" module, and give the scenario proof each platform's screenshot

  A bootstrap issue is the first issue of a repository that holds no application yet.

  Background:
    Given the ADW codebase is checked out

  Scenario: The bootstrap issue of a "mobile:kotlincm" repository is not parked by the baseline: on a base branch with the ".adw/" "adw_init" writes and no manifest or Gradle wrapper yet, the Gradle build check passes, no dev server is started, and the plan phase runs
    Given a target repository whose default branch "dev" holds the ".adw/" that "adw_init" writes for the application type "mobile:kotlincm", and no manifest and no Gradle wrapper yet
    And a workflow of the "adwSdlc" orchestrator for issue 104401 in that repository
    When the workflow runs
    Then the workflow's state records that the baseline passed on the base branch "dev"
    And the baseline's "build" check passed on the base branch "dev" with a Gradle command
    And the baseline started no dev server on its worktree of the base branch "dev"
    And the plan phase ran after the baseline
    And no park comment was posted on issue 104401
