/**
 * The phrases of feature-1105.feature that no other file defines: the Givens that seed a workflow whose orchestrator
 * holds the issue's spawn lock, or that has used resume attempts, the When that runs the orchestrator the cron
 * launched, and the Thens that read what an orchestrator that lost the lock left. The `@regression` and
 * `@regression and (@subprocess or @webhook)` hooks give the subprocess scenarios the mock infrastructure and the
 * subprocess harness. The hook here, keyed on the feature's own `@spawn-lock-loser`, only resets this file's state.
 */

import { After, Given, Then, When } from '@cucumber/cucumber';
import assert from 'assert';
import { existsSync, readFileSync, statSync } from 'fs';
import { join } from 'path';

import { AgentStateManager } from '../../../adws/core/agentState.ts';
import { AGENTS_STATE_DIR } from '../../../adws/core/config.ts';
import { readSpawnLockRecord } from '../../../adws/triggers/spawnGate.ts';
import { isOrchestratorLaunch } from '../../regression/support/harnessOrchestrators.ts';
import { describeLaunches, recordedLaunches } from '../../regression/support/launchRecorder.ts';
import { SURFACE_REPO } from '../../regression/support/mockForgeProviders.ts';
import { claimAdwId, claimIssue, ensureTargetWorkspace, requireHarness } from '../../regression/support/subprocessHarness.ts';
import { findRealBunx, runThroughHarness } from '../../regression/support/subprocessRun.ts';
import type { RegressionWorld } from '../../regression/step_definitions/world.ts';

const OWN_SCENARIOS = '@spawn-lock-loser';
const LAUNCHED_ORCHESTRATOR_TIMEOUT_MS = 120_000;

/** What a file is, as far as a write to it can tell: a write that changes nothing still moves the modification time. */
interface FileSnapshot {
  readonly content: string;
  readonly modifiedAtMs: number;
}

/** The top-level state of each adwId, as the Given that seeded it left it. */
const seededStates = new Map<string, FileSnapshot>();

/** Each stand-in is signalled once, while it is known to be alive: a pid that has ended may belong to another process by now. */
const endedStandIns = new Set<number>();

After({ tags: OWN_SCENARIOS }, function () {
  seededStates.clear();
  endedStandIns.clear();
});

function snapshotTopLevelState(adwId: string): FileSnapshot {
  const statePath = AgentStateManager.getTopLevelStatePath(adwId);
  assert.ok(existsSync(statePath), `Expected the top-level state ${statePath} to exist`);
  return { content: readFileSync(statePath, 'utf-8'), modifiedAtMs: statSync(statePath).mtimeMs };
}

/** The record the holder's `acquireIssueSpawnLock` wrote for it: the pid, and the start time read then. */
function lockHolder(issueNumber: number): { pid: number; pidStartedAt: string } {
  const holder = readSpawnLockRecord(SURFACE_REPO, issueNumber);
  assert.ok(holder, `Expected another live process to hold the spawn lock for issue ${issueNumber} in ${SURFACE_REPO.owner}/${SURFACE_REPO.repo}`);
  return holder;
}

Given(
  'the top-level state for adwId {string} records the process holding the spawn lock for issue {int} as its orchestrator, at workflowStage {string}',
  function (this: RegressionWorld, adwId: string, issueNumber: number, workflowStage: string) {
    const { pid, pidStartedAt } = lockHolder(issueNumber);
    claimAdwId(this, adwId);
    AgentStateManager.writeTopLevelState(adwId, {
      adwId,
      issueNumber,
      workflowStage,
      orchestratorScript: 'adws/adwSdlc.tsx',
      repoIdentity: { owner: SURFACE_REPO.owner, repo: SURFACE_REPO.repo },
      pid,
      pidStartedAt,
      lastSeenAt: new Date().toISOString(),
    });
    seededStates.set(adwId, snapshotTopLevelState(adwId));
  },
);

Given(
  'the prior run for adwId {string} has used {int} resume attempt(s)',
  function (adwId: string, resumeAttempts: number) {
    assert.ok(AgentStateManager.readTopLevelState(adwId), `Expected a prior run to have been seeded for adwId "${adwId}" first`);
    AgentStateManager.writeTopLevelState(adwId, { resumeAttempts });
  },
);

/** The launch runs as the cron made it, `tsx <script> <issue> <adwId> …`, so the orchestrator classifies the issue itself. */
When(
  'the orchestrator the cron launched for issue {int} runs',
  { timeout: 150_000 },
  async function (this: RegressionWorld, issueNumber: number) {
    const { recorder } = requireHarness(this);
    const launches = recordedLaunches(recorder).filter((argv) => isOrchestratorLaunch(argv) && argv[2] === String(issueNumber));
    assert.strictEqual(launches.length, 1, `Expected the cron to have launched exactly one orchestrator for issue ${issueNumber}. Launches: ${describeLaunches(recorder)}`);

    claimIssue(this, issueNumber);
    ensureTargetWorkspace(this);
    await runThroughHarness(
      this,
      {
        command: findRealBunx(),
        args: launches[0],
        timeoutMs: LAUNCHED_ORCHESTRATOR_TIMEOUT_MS,
        label: `The orchestrator the cron launched for issue ${issueNumber}`,
      },
      { recordsExitCode: true },
    );
  },
);

Then(
  'the execution log of the {string} for adwId {string} records that the spawn lock for issue {int} is held by the pid of the process holding it, exiting without running a phase',
  function (orchestrator: string, adwId: string, issueNumber: number) {
    const logPath = join(AGENTS_STATE_DIR, adwId, orchestrator, 'execution.log');
    assert.ok(existsSync(logPath), `Expected the execution log ${logPath} to exist`);
    const expected = `Spawn lock for issue #${issueNumber} is held by pid ${lockHolder(issueNumber).pid}; exiting without running a phase`;
    const executionLog = readFileSync(logPath, 'utf-8');
    assert.ok(executionLog.includes(expected), `Expected the execution log of ${orchestrator} for ${adwId} to hold "${expected}", it holds:\n${executionLog}`);
  },
);

Then('the orchestrator subprocess did not write the top-level state for adwId {string}', function (adwId: string) {
  const seeded = seededStates.get(adwId);
  assert.ok(seeded, `Expected the top-level state for adwId "${adwId}" to have been seeded first`);
  assert.deepStrictEqual(
    snapshotTopLevelState(adwId),
    seeded,
    `Expected the orchestrator subprocess to leave the top-level state for adwId "${adwId}" as it was seeded`,
  );
});

Then(
  'the top-level state for adwId {string} records the pid and start time of the process holding the spawn lock for issue {int}',
  function (adwId: string, issueNumber: number) {
    const state = AgentStateManager.readTopLevelState(adwId);
    assert.ok(state, `Expected the top-level state for adwId "${adwId}"`);
    assert.deepStrictEqual(
      { pid: state.pid, pidStartedAt: state.pidStartedAt },
      lockHolder(issueNumber),
      `Expected the top-level state for adwId "${adwId}" to name the process holding the spawn lock for issue ${issueNumber}`,
    );
  },
);
