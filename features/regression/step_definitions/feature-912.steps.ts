/**
 * Novel step definitions for feature-912.feature. Every hook is scoped to
 * `@rate-limit-in-process-wait`.
 *
 * §2-§4 drive the real `runPhase` in-process against a scripted fake phase function,
 * through an injected orchestrator clock (never fake timers — the heartbeat is a real
 * interval timer) and an injected comment-recording seam. §3's candidate/death rows drive the real
 * `evaluateCandidate` with the real spawn-gate functions and inert stubs for the rest.
 */

import { Given, When, Then, Before, After, setDefaultTimeout } from '@cucumber/cucumber';
import assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { tmpdir } from 'os';
import { spawn } from 'child_process';
import { Platform, type RepoIdentifier } from '@paysdoc/devplatform';
import type { GitContext } from '@paysdoc/devplatform/git';

import type { RegressionWorld } from '../../regression/step_definitions/world.ts';
import { setupMockInfrastructure, teardownMockInfrastructure } from '../../../test/mocks/test-harness.ts';

import { AGENTS_STATE_DIR } from '../../../adws/core/config.ts';
import { AgentStateManager } from '../../../adws/core/agentState.ts';
import { startHeartbeat, stopHeartbeat, type HeartbeatHandle } from '../../../adws/core/heartbeat.ts';
import { findHungOrchestrators, type HungOrchestrator } from '../../../adws/core/hungOrchestratorDetector.ts';
import { isProcessLive, getProcessStartTime } from '../../../adws/core/processLiveness.ts';
import type { LaunchBoundary } from '../../../adws/core/launchGitContext.ts';
import {
  CostTracker,
  runPhase,
  type PostIssueComment,
  type PhaseResult,
} from '../../../adws/core/phaseRunner.ts';
import { type WaitClock } from '../../../adws/core/rateLimitWaitPolicy.ts';
import { RateLimitError, type AgentState } from '../../../adws/types/agentTypes.ts';
import { readPauseQueue, PAUSE_QUEUE_PATH } from '../../../adws/core/pauseQueue.ts';
import type { WorkflowConfig } from '../../../adws/phases/workflowInit.ts';
import {
  acquireIssueSpawnLock,
  releaseIssueSpawnLock,
  readSpawnLockRecord,
  getSpawnLockFilePath,
} from '../../../adws/triggers/spawnGate.ts';
import { evaluateCandidate, type TakeoverDeps, type CandidateDecision } from '../../../adws/triggers/takeoverHandler.ts';
import { extractLatestAdwId } from '../../../adws/triggers/cronStageResolver.ts';

setDefaultTimeout(60_000);

const REPO: RepoIdentifier = { owner: 'acme', repo: 'widgets', platform: Platform.GitHub };
const TEST_HEARTBEAT_INTERVAL_MS = 20;
// Real time, not a multiple of the tick: no single event-loop stall (a GC pause, a throttled CI container) may outlast it.
export const TEST_HUNG_THRESHOLD_MS = 500;
const WAIT_SUSPEND_REAL_MS = 700; // real ms a wait actually blocks — longer than the hung threshold, so a stopped heartbeat would be reported

class DriverExitSentinel extends Error {}

interface ScriptedOutcome {
  readonly outcome: 'rate-limited' | 'succeeds';
  readonly rateLimitType?: string;
  readonly resetsAt?: number;
}

interface PostedComment {
  readonly issueNumber: number;
  readonly body: string;
  readonly seq: number;
}

export interface WaitEvent {
  readonly attempt: number;
  readonly until: Date;
  readonly beginState: AgentState | null;
  readonly endState: AgentState | null;
  readonly hungAtEnd: HungOrchestrator[];
  readonly seq: number;
  readonly probeNow: number;
  /** What the detector's `readTopLevelState` dep returned. */
  readonly probeState: AgentState | null;
  readonly tickStallEndedAt: number | null;
}

interface OrchestratorSetup {
  readonly adwId: string;
  readonly issueNumber: number;
  readonly repoInfo: RepoIdentifier;
  readonly worktreePath: string;
  readonly config: WorkflowConfig;
  heartbeat: HeartbeatHandle | null;
}

interface Wait912World {
  clockNow: Date | null;
  orchestrator: OrchestratorSetup | null;
  phaseScript: ScriptedOutcome[];
  scriptedPhaseName: string | null;
  attemptStarts: number[];
  waitEvents: WaitEvent[];
  posted: PostedComment[];
  seq: number;
  exited: boolean;
  exitCode: number | null;
  diedDuringFirstWait: boolean;
  firstWaitBegunResolve: (() => void) | null;
  firstWaitBegun: Promise<void>;
  candidateArrivalIssue: number | null;
  candidateDecisionsDuringWaits: CandidateDecision[];
  usedAdwIds: Set<string>;
  usedIssues: Set<number>;
  /** Seams for per-issue scenarios: each is off until a Given sets it, and `resetWorld()` turns it off again. */
  stallFromLastTickMs: number;
  stallBeforeProbeMs: number;
  stopHeartbeatAtFirstWait: boolean;
}

const world: Wait912World = {
  clockNow: null,
  orchestrator: null,
  phaseScript: [],
  scriptedPhaseName: null,
  attemptStarts: [],
  waitEvents: [],
  posted: [],
  seq: 0,
  exited: false,
  exitCode: null,
  diedDuringFirstWait: false,
  firstWaitBegunResolve: null,
  firstWaitBegun: Promise.resolve(),
  candidateArrivalIssue: null,
  candidateDecisionsDuringWaits: [],
  usedAdwIds: new Set(),
  usedIssues: new Set(),
  stallFromLastTickMs: 0,
  stallBeforeProbeMs: 0,
  stopHeartbeatAtFirstWait: false,
};

let savedQueueRaw: string | null = null;

function resetWorld(): void {
  world.clockNow = null;
  world.orchestrator = null;
  world.phaseScript = [];
  world.scriptedPhaseName = null;
  world.attemptStarts = [];
  world.waitEvents = [];
  world.posted = [];
  world.seq = 0;
  world.exited = false;
  world.exitCode = null;
  world.diedDuringFirstWait = false;
  world.firstWaitBegun = new Promise<void>((resolve) => { world.firstWaitBegunResolve = resolve; });
  world.candidateArrivalIssue = null;
  world.candidateDecisionsDuringWaits = [];
  world.usedAdwIds = new Set();
  world.usedIssues = new Set();
  world.stallFromLastTickMs = 0;
  world.stallBeforeProbeMs = 0;
  world.stopHeartbeatAtFirstWait = false;
}

export function stallFromLastHeartbeatTick(ms: number): void {
  world.stallFromLastTickMs = ms;
}

export function stallBeforeEachProbe(ms: number): void {
  world.stallBeforeProbeMs = ms;
}

export function stopHeartbeatAsFirstWaitBegins(): void {
  world.stopHeartbeatAtFirstWait = true;
}

export function recordedWaits(): readonly WaitEvent[] {
  return world.waitEvents;
}

Before({ tags: '@rate-limit-in-process-wait' }, async function (this: RegressionWorld) {
  this.mockContext = await setupMockInfrastructure();
  savedQueueRaw = fs.existsSync(PAUSE_QUEUE_PATH) ? fs.readFileSync(PAUSE_QUEUE_PATH, 'utf-8') : null;
  fs.rmSync(PAUSE_QUEUE_PATH, { force: true });
  resetWorld();
});

After({ tags: '@rate-limit-in-process-wait' }, async function (this: RegressionWorld) {
  if (world.orchestrator?.heartbeat) {
    stopHeartbeat(world.orchestrator.heartbeat);
    world.orchestrator.heartbeat = null;
  }
  for (const adwId of world.usedAdwIds) {
    try { fs.rmSync(path.join(process.cwd(), 'agents', adwId), { recursive: true, force: true }); } catch { /* best effort */ }
  }
  for (const issueNumber of world.usedIssues) {
    try { releaseIssueSpawnLock(REPO, issueNumber); } catch { /* best effort */ }
    try { fs.rmSync(getSpawnLockFilePath(REPO, issueNumber), { force: true }); } catch { /* best effort */ }
  }
  if (world.orchestrator?.worktreePath) {
    try { fs.rmSync(world.orchestrator.worktreePath, { recursive: true, force: true }); } catch { /* best effort */ }
  }
  if (savedQueueRaw !== null) {
    fs.mkdirSync('agents', { recursive: true });
    fs.writeFileSync(PAUSE_QUEUE_PATH, savedQueueRaw, 'utf-8');
  } else {
    fs.rmSync(PAUSE_QUEUE_PATH, { force: true });
  }
  await teardownMockInfrastructure();
  this.mockContext = null;
});

function isoToEpochSeconds(iso: string): number {
  return Math.floor(new Date(iso).getTime() / 1000);
}

// ── ORCHESTRATOR SETUP (§2-§4) ──────────────────────────────────────────────────────

Given('the orchestrator\'s clock reads {string}', function (isoTimestamp: string) {
  world.clockNow = new Date(isoTimestamp);
});

Given(
  'an orchestrator for issue {int} in the target repository {string} is running under adwId {string}',
  function (issueNumber: number, targetRepoFullName: string, adwId: string) {
    const [owner, repo] = targetRepoFullName.split('/');
    const worktreePath = fs.mkdtempSync(path.join(tmpdir(), `adw-912-worktree-${issueNumber}-`));
    const repoInfo: RepoIdentifier = { owner, repo, platform: Platform.GitHub };
    const branchName = `wait912-issue-${issueNumber}`;
    const orchestratorStatePath = path.join(AGENTS_STATE_DIR, adwId, 'orchestrator');
    fs.mkdirSync(orchestratorStatePath, { recursive: true });

    AgentStateManager.writeTopLevelState(adwId, {
      adwId,
      issueNumber,
      workflowStage: 'starting',
      pid: process.pid,
      pidStartedAt: getProcessStartTime(process.pid) ?? '',
      branchName,
      lastSeenAt: new Date().toISOString(),
    });

    const acquired = acquireIssueSpawnLock(repoInfo, issueNumber, process.pid);
    assert.ok(acquired, `Expected to acquire the spawn lock for issue ${issueNumber}`);

    const heartbeat = startHeartbeat(adwId, TEST_HEARTBEAT_INTERVAL_MS);

    const config = {
      adwId,
      issueNumber,
      orchestratorName: 'sdlc-orchestrator',
      worktreePath,
      branchName,
      targetRepo: { owner, repo, cloneUrl: `https://example.invalid/${owner}/${repo}.git` },
      orchestratorStatePath,
      ctx: { issueNumber, adwId },
      completedPhases: [],
    } as unknown as WorkflowConfig;

    world.orchestrator = { adwId, issueNumber, repoInfo, worktreePath, config, heartbeat };
    world.usedAdwIds.add(adwId);
    world.usedIssues.add(issueNumber);
  },
);

function requireOrchestrator(): OrchestratorSetup {
  assert.ok(world.orchestrator, 'Expected a running orchestrator to have been set up first');
  return world.orchestrator;
}

function requireClock(): Date {
  assert.ok(world.clockNow, 'Expected the orchestrator clock to have been set first');
  return world.clockNow;
}

Given(
  'the {string} phase is rejected by {int} five-hour limits in a row, the first resetting at {string} and each later one five hours after the one before, and then succeeds',
  function (phase: string, count: number, firstIso: string) {
    const firstEpoch = isoToEpochSeconds(firstIso);
    const script: ScriptedOutcome[] = [];
    for (let i = 0; i < count; i++) {
      script.push({ outcome: 'rate-limited', rateLimitType: 'five_hour', resetsAt: firstEpoch + i * 5 * 3600 });
    }
    script.push({ outcome: 'succeeds' });
    world.scriptedPhaseName = phase;
    world.phaseScript = script;
  },
);

// ── THE PHASE RUNNER'S WHEN ─────────────────────────────────────────────────────────

function buildScriptedPhaseFn(): (config: WorkflowConfig) => Promise<PhaseResult> {
  let call = 0;
  return async (): Promise<PhaseResult> => {
    const idx = call++;
    world.attemptStarts.push(requireClock().getTime());
    assert.ok(idx < world.phaseScript.length, `Scripted phase called more times (${idx + 1}) than scripted (${world.phaseScript.length})`);
    const step = world.phaseScript[idx];
    if (step.outcome === 'rate-limited') {
      throw new RateLimitError(world.scriptedPhaseName ?? 'unknown', {
        ...(step.rateLimitType ? { rateLimitType: step.rateLimitType } : {}),
        ...(step.resetsAt !== undefined ? { resetsAt: step.resetsAt } : {}),
      });
    }
    return { costUsd: 0, modelUsage: {}, phaseCostRecords: [] };
  };
}

function buildMinimalBoundary(worktreePath: string): LaunchBoundary {
  return {
    repoId: REPO,
    gitContext: { worktreePathFor: () => worktreePath } as unknown as GitContext,
    providers: {},
  } as unknown as LaunchBoundary;
}

/** Real spawn-gate functions; inert stubs for everything this harness cannot reach. */
function buildCandidateTakeoverDeps(o: OrchestratorSetup): TakeoverDeps {
  return {
    acquireIssueSpawnLock: (repoInfo, issueNumber, ownPid) => acquireIssueSpawnLock(repoInfo, issueNumber, ownPid),
    releaseIssueSpawnLock: (repoInfo, issueNumber) => releaseIssueSpawnLock(repoInfo, issueNumber),
    readSpawnLockRecord: (repoInfo, issueNumber) => readSpawnLockRecord(repoInfo, issueNumber),
    resolveAdwId: () => {
      const startingComment = { body: `**ADW ID:** \`${o.adwId}\`` };
      const waitComments = world.posted.filter(p => p.issueNumber === o.issueNumber).map(p => ({ body: p.body }));
      return extractLatestAdwId([startingComment, ...waitComments]);
    },
    readTopLevelState: (adwId) => AgentStateManager.readTopLevelState(adwId),
    isProcessLive: (pid, pidStartedAt) => isProcessLive(pid, pidStartedAt),
    killProcess: () => { throw new Error('killProcess must not be called in this harness'); },
    resetWorktree: () => { /* recorded implicitly: no assertion needs its args */ },
    deriveStageFromRemote: () => 'awaiting_merge',
    writeTopLevelState: (adwId, state) => AgentStateManager.writeTopLevelState(adwId, state),
    commentOnIssue: () => { /* not asserted by this feature's scenarios */ },
    probeWorktree: () => ({
      registration: 'healthy',
      indexLock: 'absent',
      interruptedOp: 'none',
      headOnExpectedBranch: true,
      liveOwner: false,
    }),
    clearOrphanedIndexLock: () => { /* not asserted by this feature's scenarios */ },
  };
}

function blockEventLoop(ms: number): number {
  const releaseAt = Date.now() + ms;
  while (Date.now() < releaseAt) { /* a stall is synchronous work: no timer runs meanwhile */ }
  return Date.now();
}

function nextHeartbeatTick(adwId: string): Promise<void> {
  const lastSeenBefore = AgentStateManager.readTopLevelState(adwId)?.lastSeenAt;
  return new Promise<void>((resolve) => {
    const poll = (): void => {
      if (AgentStateManager.readTopLevelState(adwId)?.lastSeenAt === lastSeenBefore) {
        setImmediate(poll);
        return;
      }
      resolve();
    };
    setImmediate(poll);
  });
}

/**
 * Stalls from the check phase, right after a heartbeat tick, and never from a timer callback: a stall inside the
 * timers phase that fires the wait's own timer leaves the overdue tick to the next loop iteration, which no yield
 * can reorder. The final timer is armed before the stall so that it falls due ahead of the heartbeat's next tick.
 */
async function stallAfterNextHeartbeatTick(adwId: string, stallMs: number): Promise<number> {
  await nextHeartbeatTick(adwId);
  const finalTimerFired = new Promise<void>((resolve) => setTimeout(resolve, 1));
  const stallEndedAt = blockEventLoop(stallMs);
  await finalTimerFired;
  return stallEndedAt;
}

function makeOrchestratorClock(o: OrchestratorSetup): WaitClock {
  return {
    now: () => requireClock(),
    sleep: async (ms: number): Promise<void> => {
      const until = new Date(requireClock().getTime() + ms);
      const beginState = AgentStateManager.readTopLevelState(o.adwId);
      if (world.stopHeartbeatAtFirstWait && world.waitEvents.length === 0 && o.heartbeat) {
        stopHeartbeat(o.heartbeat);
        o.heartbeat = null;
      }
      world.firstWaitBegunResolve?.();

      if (world.diedDuringFirstWait && world.waitEvents.length === 0) {
        return new Promise<void>(() => { /* never resolves: the process dies mid-wait */ });
      }

      await new Promise<void>((resolve) => setTimeout(resolve, WAIT_SUSPEND_REAL_MS));

      const tickStallEndedAt = world.stallFromLastTickMs > 0
        ? await stallAfterNextHeartbeatTick(o.adwId, world.stallFromLastTickMs)
        : null;

      // After a stalled loop this timer can fire ahead of an overdue heartbeat tick, and its continuation runs before
      // later timers do: yield past the timers phase so a tick that fell due alongside it writes lastSeenAt before the probe reads it.
      await new Promise<void>((resolve) => setImmediate(resolve));

      if (world.candidateArrivalIssue === o.issueNumber) {
        const decision = evaluateCandidate(
          { issueNumber: o.issueNumber, boundary: buildMinimalBoundary(o.worktreePath) },
          buildCandidateTakeoverDeps(o),
        );
        world.candidateDecisionsDuringWaits.push(decision);
      }

      // Nothing between the stall and the probe may yield, or a heartbeat tick could land in between.
      if (world.stallBeforeProbeMs > 0) blockEventLoop(world.stallBeforeProbeMs);
      const probeNow = Date.now();
      let probeState: AgentState | null = null;
      const hungAtEnd = findHungOrchestrators(probeNow, TEST_HUNG_THRESHOLD_MS, {
        listAdwIds: () => [o.adwId],
        readTopLevelState: (adwId) => {
          probeState = AgentStateManager.readTopLevelState(adwId);
          return probeState;
        },
        isProcessLive: (pid, pidStartedAt) => isProcessLive(pid, pidStartedAt),
      });
      const endState = AgentStateManager.readTopLevelState(o.adwId);

      world.waitEvents.push({
        attempt: world.waitEvents.length + 1,
        until,
        beginState,
        endState,
        hungAtEnd,
        seq: world.seq++,
        probeNow,
        probeState,
        tickStallEndedAt,
      });
      world.clockNow = until;
    },
  };
}

async function simulateOrchestratorDeath(o: OrchestratorSetup): Promise<void> {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60000)'], { stdio: 'ignore' });
  await new Promise<void>((resolve, reject) => {
    child.once('spawn', () => resolve());
    child.once('error', reject);
  });
  const deadPid = child.pid;
  assert.ok(deadPid, 'Expected the throwaway child process to have a pid');
  await new Promise<void>((resolve) => setTimeout(resolve, 30));
  const deadPidStartedAt = getProcessStartTime(deadPid) ?? '';
  assert.ok(deadPidStartedAt, 'Expected to capture a start-time token for the throwaway child');

  await new Promise<void>((resolve) => {
    child.once('exit', () => resolve());
    child.kill('SIGKILL');
  });

  AgentStateManager.writeTopLevelState(o.adwId, { pid: deadPid, pidStartedAt: deadPidStartedAt });

  const lockFilePath = getSpawnLockFilePath(o.repoInfo, o.issueNumber);
  const existingLock = JSON.parse(fs.readFileSync(lockFilePath, 'utf-8')) as Record<string, unknown>;
  fs.writeFileSync(lockFilePath, JSON.stringify({ ...existingLock, pid: deadPid, pidStartedAt: deadPidStartedAt }, null, 2), 'utf-8');
}

async function driveOrchestratedPhase(phase: string, anonymous: boolean): Promise<void> {
  const o = requireOrchestrator();
  const clock = makeOrchestratorClock(o);
  const postComment: PostIssueComment = (issueNumber, body) => {
    world.posted.push({ issueNumber, body, seq: world.seq++ });
  };
  const tracker = new CostTracker();
  const phaseFn = buildScriptedPhaseFn();

  const originalExit = process.exit;
  process.exit = ((code?: number) => {
    world.exited = true;
    world.exitCode = code ?? 0;
    throw new DriverExitSentinel();
  }) as typeof process.exit;

  const runPromise = runPhase(o.config, tracker, phaseFn, anonymous ? undefined : phase, { clock, postComment })
    .catch((err) => {
      if (err instanceof DriverExitSentinel) return;
      throw err;
    })
    .finally(() => { process.exit = originalExit; });

  if (world.diedDuringFirstWait) {
    await world.firstWaitBegun;
    // The abandoned run never settles, so its finally would never restore the real exit.
    process.exit = originalExit;
    runPromise.catch(() => { /* abandoned: this wait never resolves */ });
    if (o.heartbeat) { stopHeartbeat(o.heartbeat); o.heartbeat = null; }
    await simulateOrchestratorDeath(o);
    return;
  }

  await runPromise;
  if (o.heartbeat) { stopHeartbeat(o.heartbeat); o.heartbeat = null; }
}

When('the phase runner runs the {string} phase', async function (phase: string) {
  await driveOrchestratedPhase(phase, false);
});

// ── §2/§3 THEN: ATTEMPTS, WAITS, STAGE, HEARTBEAT, DETECTOR, CANDIDATES ─────────────

Then('the {string} phase ran {int} time(s)', function (phase: string, n: number) {
  void phase;
  assert.strictEqual(world.attemptStarts.length, n);
});

Then('the orchestrator waited in-process {int} times, each until the reset time reported by the rejection before it', function (n: number) {
  assert.strictEqual(world.waitEvents.length, n);
  world.waitEvents.forEach((e, i) => {
    const rejection = world.phaseScript[i];
    assert.strictEqual(typeof rejection.resetsAt, 'number', `Expected scripted rejection ${i + 1} to carry a reset time`);
    assert.strictEqual(e.until.getTime(), (rejection.resetsAt as number) * 1000);
  });
});

Then('the orchestrator never exited', function () {
  assert.strictEqual(world.exited, false, `Expected no process.exit call, but got code ${world.exitCode}`);
});

// ── WAIT COMMENTS ────────────────────────────────────────────────────────────────────

function postedFor(issueNumber: number): PostedComment[] {
  return world.posted.filter(p => p.issueNumber === issueNumber);
}

Then('the wait comments on issue {int} carry the attempt numbers 1 to {int}, in order', function (issueNumber: number, n: number) {
  const comments = postedFor(issueNumber);
  assert.strictEqual(comments.length, n);
  comments.forEach((c, i) => {
    assert.ok(c.body.includes(`**Attempt:** ${i + 1}`), `Expected attempt ${i + 1} in comment ${i}`);
  });
});

// ── §4 PAUSE QUEUE ───────────────────────────────────────────────────────────────────

Then('the pause queue does not hold adwId {string}', function (adwId: string) {
  const entry = readPauseQueue().find(e => e.adwId === adwId);
  assert.strictEqual(entry, undefined, `Expected no pause-queue entry for adwId ${adwId}`);
});
