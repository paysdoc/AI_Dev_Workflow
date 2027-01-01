/**
 * Novel step definitions for feature-911.feature. Reuses the shared harness (probeStub,
 * the mock GitHub / gh-shadow infrastructure, the saved-and-restored queue file, the seeded-
 * entry map) — see feature-902.steps.ts and feature-902-queue.steps.ts for the Before/After
 * hooks this file's scenarios run under (widened to `(@pause-queue-probe or @adw-907 or @adw-910
 * or @adw-911 or @pause-queue-reset-time or @pause-queue-ownership or @rate-limit-detection) and
 * not @adw-908 and not @adw-812`). This file owns only what those do not already provide: the
 * scanning-cron descriptor parser, the cron-qualified scanner step, the remove-before-spawn
 * seam, the held spawn lock, and the real cron process (§4).
 */

import { Given, When, Before, After } from '@cucumber/cucumber';
import assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { tmpdir } from 'os';
import { spawn as realSpawn, type ChildProcess } from 'child_process';
import { Platform, type RepoIdentifier } from '@paysdoc/devplatform';

import {
  getSeededEntry,
  scanningCronFor,
  runOneProbeCycle,
  replayGhCommentLog,
} from '../../regression/step_definitions/feature-902-queue.steps.ts';
import {
  createRealCronWorld,
  spawnRealCron,
  killRealCronWorld,
  waitForRealCron,
  type RealCronWorld,
} from './realCronProcess.ts';

import { readPauseQueue } from '../../../adws/core/pauseQueue.ts';
import type { RegressionWorld } from './world.ts';
import { acquireIssueSpawnLock, releaseIssueSpawnLock } from '../../../adws/triggers/spawnGate.ts';
import type { ScanningCronIdentity } from '../../../adws/triggers/pauseQueueDecider.ts';
import type { SpawnOrchestrator } from '../../../adws/triggers/pauseQueueResume.ts';

const AUTH_GATE_PATH = path.join('agents', '.auth_gate');

// Matches "the cron polling the target repository R" / "the self-host cron on a host checked
// out at R" — the exact prose the .feature file uses to name which cron makes a scan or a
// decision.
const CRON_TARGET_REPO_RE = /^the cron polling the target repository "([^"]+)"$/;
const CRON_SELF_HOST_RE = /^the self-host cron on a host checked out at "([^"]+)"$/;

function parseScanningCron(descriptor: string): ScanningCronIdentity {
  const targetMatch = descriptor.match(CRON_TARGET_REPO_RE);
  if (targetMatch) return scanningCronFor(targetMatch[1]);
  const selfHostMatch = descriptor.match(CRON_SELF_HOST_RE);
  if (selfHostMatch) return scanningCronFor(selfHostMatch[1], { selfHost: true });
  throw new Error(`Unrecognized scanning-cron descriptor: "${descriptor}"`);
}

// At the moment it is invoked, reads agents/paused_queue.json synchronously and records
// whether the entry for the adwId it launches is present, then hands the same arguments to
// the real child_process.spawn — the fixture orchestrator still starts and the readiness
// window still runs on real timers.
const presentAtSpawn = new Map<string, boolean>();

const spawnSeam: SpawnOrchestrator = (command, args, options) => {
  const adwId = args[3];
  if (typeof adwId === 'string') {
    presentAtSpawn.set(adwId, readPauseQueue().some((e) => e.adwId === adwId));
  }
  return realSpawn(command, args as string[], options);
};

interface HeldLock {
  proc: ChildProcess;
  repoInfo: RepoIdentifier;
  issueNumber: number;
}

const heldLocks = new Map<string, HeldLock>();

const realCronWorld: RealCronWorld & { targetReposDir: string } = { ...createRealCronWorld(), targetReposDir: '' };
let savedAuthGate: string | null = null;

Before({ tags: '@adw-911 or @pause-queue-ownership' }, function () {
  presentAtSpawn.clear();
  Object.assign(realCronWorld, createRealCronWorld());
  realCronWorld.targetReposDir = '';
  savedAuthGate = fs.existsSync(AUTH_GATE_PATH) ? fs.readFileSync(AUTH_GATE_PATH, 'utf-8') : null;
  fs.rmSync(AUTH_GATE_PATH, { force: true });
});

/** Also called by the feature-959 hooks, whose rows reuse the held-lock phrase but run under their own harness. */
export function releaseHeldSpawnLocks(): void {
  for (const held of heldLocks.values()) {
    try { held.proc.kill('SIGKILL'); } catch { /* already dead */ }
    try { releaseIssueSpawnLock(held.repoInfo, held.issueNumber); } catch { /* best effort */ }
  }
  heldLocks.clear();
}

After({ tags: '@adw-911 or @pause-queue-ownership' }, function () {
  releaseHeldSpawnLocks();

  killRealCronWorld(realCronWorld);
  if (realCronWorld.targetReposDir) {
    try { fs.rmSync(realCronWorld.targetReposDir, { recursive: true, force: true }); } catch { /* best effort */ }
  }

  if (savedAuthGate !== null) {
    fs.mkdirSync(path.dirname(AUTH_GATE_PATH), { recursive: true });
    fs.writeFileSync(AUTH_GATE_PATH, savedAuthGate);
  } else {
    fs.rmSync(AUTH_GATE_PATH, { force: true });
  }
  savedAuthGate = null;
});

Given('another live process holds the spawn lock for issue {int} in the repository {string}', function (this: RegressionWorld, issueNumber: number, repoFullName: string) {
  const [owner, repo] = repoFullName.split('/');
  const repoInfo: RepoIdentifier = { owner, repo, platform: Platform.GitHub };
  const proc = realSpawn('sleep', ['60'], { stdio: 'ignore' });
  assert.ok(proc.pid, 'Expected the throwaway long-lived process to have a pid');
  const acquired = acquireIssueSpawnLock(repoInfo, issueNumber, proc.pid);
  assert.ok(acquired, `Expected to acquire the spawn lock for ${repoFullName}#${issueNumber}`);
  heldLocks.set(`${repoFullName}#${issueNumber}`, { proc, repoInfo, issueNumber });
  // Only feature-911's and feature-959's hooks release it otherwise, so under a @regression row the holder and its lock would outlive the scenario.
  this.cleanup.push(releaseHeldSpawnLocks);
});

When(
  /^the pause-queue scanner of (.+) runs two overlapping probe cycles, the second starting while the first cycle's relaunch of issue (\d+) is still inside its readiness window$/,
  async function (cronDescriptor: string, issueNumberStr: string) {
    const scanningCron = parseScanningCron(cronDescriptor);
    const issueNumber = Number(issueNumberStr);
    const seeded = getSeededEntry(issueNumber);
    assert.ok(seeded, `Expected issue ${issueNumber} to have a known pause-queue entry`);

    let resolveSpawned: () => void;
    const spawnedPromise = new Promise<void>((resolve) => { resolveSpawned = resolve; });
    const trackingSpawn: SpawnOrchestrator = (command, args, options) => {
      const child = spawnSeam(command, args, options);
      if (args[3] === seeded.entry.adwId) resolveSpawned();
      return child;
    };

    const firstCyclePromise = runOneProbeCycle(1, scanningCron, trackingSpawn);
    await spawnedPromise;
    await runOneProbeCycle(2, scanningCron, spawnSeam);
    await firstCyclePromise;
  },
);

Given('the rate-limit probe reports the limit has cleared', function () {
  // No-op: the real cron process spawned below always points CLAUDE_CODE_PATH at
  // test/mocks/claude-cli-stub.ts, whose default reply (no rate-limit text, exit 0) the
  // probe classifies `clear`. This step documents that precondition for the reader.
});

Given('a cron trigger process launched with --target-repo {string} completes its first probing poll tick', async function (repoFullName: string) {
  realCronWorld.targetReposDir = fs.mkdtempSync(path.join(tmpdir(), 'adw-911-cron-targets-'));
  spawnRealCron(realCronWorld, repoFullName, {
    PROBE_INTERVAL_CYCLES: '1',
    TARGET_REPOS_DIR: realCronWorld.targetReposDir,
  });
  await waitForRealCron(realCronWorld, () => realCronWorld.stdout.includes('CRON trigger (backlog sweeper) started'), 15_000, 'cron trigger startup line');
  await waitForRealCron(
    realCronWorld,
    () => realCronWorld.stdout.includes('POLL:') || realCronWorld.stdout.includes('checkAndTrigger: tick failed'),
    20_000,
    'the first probing tick to complete',
  );
  await replayGhCommentLog();
});
