@regression @spawn-lock-loser
Feature: An orchestrator that loses an issue's spawn lock leaves the top-level state as the lock holder recorded it and uses up none of the workflow's resume attempts, and the cron launches no second orchestrator for a timed-out workflow whose relaunched orchestrator is still starting up

  The spawn lock is the per-issue lock under agents/spawn_locks/ that the one orchestrator running an issue's workflow holds.

  Background:
    Given the ADW codebase is checked out

  @subprocess
  Scenario Outline: An orchestrator started for a workflow whose live orchestrator holds the issue's spawn lock at "<stage>" exits 0 without running a phase, logs the pid that holds the lock, and leaves the top-level state as the lock holder recorded it
    Given an issue <issue> exists in the mock issue tracker
    And another live process holds the spawn lock for issue <issue> in the repository "acme/widgets"
    And the top-level state for adwId "<adwId>" records the process holding the spawn lock for issue <issue> as its orchestrator, at workflowStage "<stage>"
    When the "sdlc" orchestrator is invoked with adwId "<adwId>" and issue <issue>
    Then the orchestrator subprocess exited 0
    And the execution log of the "sdlc-orchestrator" for adwId "<adwId>" records that the spawn lock for issue <issue> is held by the pid of the process holding it, exiting without running a phase
    And the orchestrator subprocess did not write the top-level state for adwId "<adwId>"
    And the top-level state for adwId "<adwId>" records the pid and start time of the process holding the spawn lock for issue <issue>
    And the state file for adwId "<adwId>" records workflowStage "<stage>"

    Examples:
      | stage         | issue  | adwId                       |
      | starting      | 110501 | throwaway1105-held-starting |
      | build_running | 110502 | throwaway1105-held-build    |

  @subprocess
  Scenario: The orchestrator the cron relaunches for a timed-out workflow that has used 2 resume attempts finds the spawn lock taken first by another live process, exits 0 without running a phase, and leaves the workflow at "phase_timeout" with 2 resume attempts used
    Given an issue 110503 exists in the mock issue tracker
    And issue 110503 holds an ADW workflow comment for adwId "throwaway1105-lost-resume"
    And a prior run for adwId "throwaway1105-lost-resume" recorded workflowStage "phase_timeout" for the repository "acme/widgets"
    And the prior run for adwId "throwaway1105-lost-resume" has used 2 resume attempts
    When the cron probe runs once
    Then the "sdlc" orchestrator was launched for issue 110503
    When another live process holds the spawn lock for issue 110503 in the repository "acme/widgets"
    And the orchestrator the cron launched for issue 110503 runs
    Then the orchestrator subprocess exited 0
    And the execution log of the "sdlc-orchestrator" for adwId "throwaway1105-lost-resume" records that the spawn lock for issue 110503 is held by the pid of the process holding it, exiting without running a phase
    And the state file for adwId "throwaway1105-lost-resume" records workflowStage "phase_timeout"
    And the top-level state for adwId "throwaway1105-lost-resume" records a resume attempt count of 2

  @subprocess
  Scenario: The orchestrator the cron relaunches for a timed-out workflow that has used 1 resume attempt takes the free spawn lock, and its relaunch is counted as the workflow's second resume attempt
    Given an issue 110504 exists in the mock issue tracker
    And issue 110504 holds an ADW workflow comment for adwId "throwaway1105-won-resume"
    And a prior run for adwId "throwaway1105-won-resume" recorded workflowStage "phase_timeout" for the repository "acme/widgets"
    And the prior run for adwId "throwaway1105-won-resume" has used 1 resume attempt
    And no spawn lock exists for issue 110504
    When the cron probe runs once
    Then the "sdlc" orchestrator was launched for issue 110504
    When the orchestrator the cron launched for issue 110504 runs
    Then the top-level state for adwId "throwaway1105-won-resume" records a resume attempt count of 2
