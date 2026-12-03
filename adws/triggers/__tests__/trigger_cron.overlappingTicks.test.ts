/**
 * The cron starts a tick every poll interval whether or not the last one has finished, so a tick may still be awaiting a
 * slow step when the next one starts. These tests start that next tick themselves while the first is parked.
 *
 * Every cadence is mocked to CADENCE. This file is the only caller of `checkAndTrigger` in its module instance, and every
 * call passes a boundary, so `ticksStarted` equals the module's own cycle counter. The mocks below keep a tick hermetic,
 * as in trigger_cron.test.ts.
 *
 * The first-tick test drives the module's first tick, so it must remain the first test to start one. The tests after it
 * never see that cycle: `advanceUntilCadenceIn` aligns from `ticksStarted` to the next multiple of CADENCE.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { CADENCE } = vi.hoisted(() => ({ CADENCE: 3 }));

vi.mock('../cronRepoResolver', () => ({
  resolveCronRepo: vi.fn(() => ({
    repoInfo: { owner: 'test-owner', repo: 'test-repo' },
    targetRepo: null,
  })),
  buildCronTargetRepoArgs: vi.fn(() => []),
}));

vi.mock('../../core/localRepoIdentity', () => ({
  readLocalRepoIdentity: vi.fn(() => ({ owner: 'test-owner', repo: 'test-repo', platform: 'github' })),
}));

vi.mock('../../forge/linkedPrDetector', () => ({
  fetchLinkedPRs: vi.fn(() => []),
}));

vi.mock('../../forge/prCommentDetector', () => ({
  hasUnaddressedComments: vi.fn(() => false),
}));

vi.mock('../../core/workflowCommentParsing', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../core/workflowCommentParsing')>();
  return { ...actual, isCancelComment: vi.fn(() => false) };
});

vi.mock('../cronProcessGuard', () => ({
  registerAndGuard: vi.fn(() => true),
}));

vi.mock('../../core/hungOrchestratorDetector', () => ({
  findHungOrchestrators: vi.fn(() => []),
}));

vi.mock('../../core/agentState', () => ({
  AgentStateManager: {
    readTopLevelState: vi.fn(() => null),
    writeTopLevelState: vi.fn(),
  },
}));

vi.mock('../pauseQueueScanner', () => ({
  scanPauseQueue: vi.fn(() => Promise.resolve()),
}));

vi.mock('../devServerJanitor', () => ({
  runJanitorPass: vi.fn(() => Promise.resolve()),
}));

vi.mock('../deviceJanitor', () => ({
  runDeviceJanitorPass: vi.fn(() => Promise.resolve()),
}));

vi.mock('../cronIssueFilter', () => ({
  filterEligibleIssues: vi.fn(() => ({ eligible: [], filteredAnnotations: [], overlapDeferrals: [] })),
  resolveTouchedFilesFromBody: vi.fn(() => []),
}));

vi.mock('../cronStageResolver', () => ({
  resolveIssueWorkflowStage: vi.fn(),
  isActiveStage: vi.fn(() => false),
}));

vi.mock('../cancelHandler', () => ({
  handleCancelDirective: vi.fn(),
}));

vi.mock('../continueHandler', () => ({
  handleContinueDirective: vi.fn(() => false),
  buildContinueHandlerDeps: vi.fn(() => ({ readTopLevelState: vi.fn(), writeTopLevelState: vi.fn(), now: vi.fn() })),
}));

vi.mock('../issueEligibility', () => ({
  checkIssueEligibility: vi.fn(() => Promise.resolve({ eligible: false, reason: 'test' })),
}));

vi.mock('../webhookGatekeeper', () => ({
  classifyAndSpawnWorkflow: vi.fn(() => Promise.resolve()),
  spawnDetached: vi.fn(),
}));

vi.mock('../takeoverHandler', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../takeoverHandler')>()),
  evaluateCandidate: vi.fn(),
}));

vi.mock('../spawnGate', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../spawnGate')>()),
  releaseIssueSpawnLock: vi.fn(),
}));

vi.mock('../../core/authGate', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../core/authGate')>();
  return { ...actual, readAuthGate: vi.fn(() => null), clearAuthGate: vi.fn() };
});

vi.mock('../scanAuthQueue', () => ({
  scanAuthQueue: vi.fn(() => Promise.resolve(0)),
}));

vi.mock('../../core/slackNotifier', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../core/slackNotifier')>();
  return {
    ...actual,
    sendSlackDetectionNotification: vi.fn(() => Promise.resolve()),
    sendSlackRecoveryNotification: vi.fn(() => Promise.resolve()),
  };
});

vi.mock('../../core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../core')>();
  return {
    ...actual,
    log: vi.fn(),
    getTargetRepoWorkspacePath: vi.fn(() => '/tmp/test-repo'),
    HUNG_DETECTOR_INTERVAL_CYCLES: CADENCE,
    JANITOR_INTERVAL_CYCLES: CADENCE,
    PROMOTION_PROPOSAL_INTERVAL_CYCLES: CADENCE,
    PER_ISSUE_SCENARIO_SWEEP_INTERVAL_CYCLES: CADENCE,
    PROMOTION_DECISION_INTERVAL_CYCLES: CADENCE,
    DOCS_INDEX_SWEEP_INTERVAL_CYCLES: CADENCE,
  };
});

import { checkAndTrigger, type CadencePasses } from '../trigger_cron';
import { scanAuthQueue } from '../scanAuthQueue';
import { scanPauseQueue } from '../pauseQueueScanner';
import { runJanitorPass } from '../devServerJanitor';
import { runDeviceJanitorPass } from '../deviceJanitor';
import { findHungOrchestrators } from '../../core/hungOrchestratorDetector';
import { log, type LaunchBoundary } from '../../core';

const BOUNDARY = {
  repoId: { owner: 'test-owner', repo: 'test-repo' },
  providers: { issueTracker: { listIssues: () => [] }, codeHost: {} },
} as unknown as LaunchBoundary;

const ALL_PASSES = ['promotionProposal', 'perIssueSweep', 'promotionDecision', 'regressionAuditDecision', 'docsIndexSweep'];

let ticksStarted = 0;

interface Gate {
  readonly opened: Promise<void>;
  readonly open: () => void;
}

/** The repo compiles against ES2020, which types no `Promise.withResolvers`. */
function gate(): Gate {
  let open = (): void => undefined;
  const opened = new Promise<void>((resolve) => {
    open = () => resolve();
  });
  return { opened, open };
}

function startTick(passes?: CadencePasses): Promise<void> {
  ticksStarted += 1;
  return checkAndTrigger(BOUNDARY, passes);
}

/** Runs plain ticks until the cycle `ticksAhead` ticks from now is a cadence cycle; an advance may pass through one. */
async function advanceUntilCadenceIn(ticksAhead: number): Promise<void> {
  while ((ticksStarted + ticksAhead) % CADENCE !== 0) await startTick();
  vi.clearAllMocks();
}

function recordingPasses(ran: string[]): CadencePasses {
  const recording = (name: keyof CadencePasses) => async (): Promise<void> => {
    ran.push(name);
  };
  return {
    promotionProposal: recording('promotionProposal'),
    perIssueSweep: recording('perIssueSweep'),
    promotionDecision: recording('promotionDecision'),
    regressionAuditDecision: recording('regressionAuditDecision'),
    docsIndexSweep: recording('docsIndexSweep'),
  };
}

/** The next tick's auth-queue scan opens `started`, then waits for `release`. */
function parkNextAuthQueueScan(started: Gate, release: Gate): void {
  vi.mocked(scanAuthQueue).mockImplementationOnce(async () => {
    started.open();
    await release.opened;
    return 0;
  });
}

describe('checkAndTrigger — the first tick after the cron starts', () => {
  it('runs only the two decision passes in the first tick after the cron starts, and no gated pass in a second tick that starts while the first is still deciding', async () => {
    expect(ticksStarted).toBe(0);
    const started = gate();
    const release = gate();
    const first: string[] = [];
    const second: string[] = [];
    const slowDecision = async (): Promise<void> => {
      first.push('promotionDecision');
      started.open();
      await release.opened;
    };

    const firstTick = startTick({ ...recordingPasses(first), promotionDecision: slowDecision });
    await started.opened;
    await startTick(recordingPasses(second));
    release.open();
    await firstTick;

    expect(first).toEqual(['promotionDecision', 'regressionAuditDecision']);
    expect(second).toEqual([]);
    expect(findHungOrchestrators).not.toHaveBeenCalled();
    expect(runJanitorPass).not.toHaveBeenCalled();
    expect(runDeviceJanitorPass).not.toHaveBeenCalled();
  });
});

describe('checkAndTrigger — ticks that overlap', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(scanAuthQueue).mockReset();
  });

  it('runs the decision passes and the docs-index sweep of a cadence tick whose Per-Issue Sweep outlasts the next tick', async () => {
    await advanceUntilCadenceIn(1);
    const started = gate();
    const release = gate();
    const ran: string[] = [];
    const overlapping: string[] = [];
    const slowSweep = async (): Promise<void> => {
      ran.push('perIssueSweep');
      started.open();
      await release.opened;
    };

    const cadenceTick = startTick({ ...recordingPasses(ran), perIssueSweep: slowSweep });
    await started.opened;
    await startTick(recordingPasses(overlapping));
    release.open();
    await cadenceTick;

    expect(ran).toEqual(ALL_PASSES);
    expect(overlapping).toEqual([]);
  });

  it('runs every gated pass of a cadence tick whose auth-queue scan outlasts the next tick', async () => {
    await advanceUntilCadenceIn(1);
    const started = gate();
    const release = gate();
    const ran: string[] = [];
    const overlapping: string[] = [];
    parkNextAuthQueueScan(started, release);

    const cadenceTick = startTick(recordingPasses(ran));
    await started.opened;
    await startTick(recordingPasses(overlapping));
    release.open();
    await cadenceTick;

    expect(findHungOrchestrators).toHaveBeenCalledTimes(1);
    expect(runJanitorPass).toHaveBeenCalledTimes(1);
    expect(runDeviceJanitorPass).toHaveBeenCalledTimes(1);
    expect(ran).toEqual(ALL_PASSES);
    expect(overlapping).toEqual([]);
  });

  it("does not run a cadence cycle's passes again in the slow tick of the cycle before it", async () => {
    await advanceUntilCadenceIn(2);
    const started = gate();
    const release = gate();
    const eve: string[] = [];
    const due: string[] = [];
    parkNextAuthQueueScan(started, release);

    const eveTick = startTick(recordingPasses(eve));
    await started.opened;
    await startTick(recordingPasses(due));
    release.open();
    await eveTick;

    expect(due).toEqual(ALL_PASSES);
    expect(eve).toEqual([]);
    expect(findHungOrchestrators).toHaveBeenCalledTimes(1);
    expect(runJanitorPass).toHaveBeenCalledTimes(1);
  });

  it("hands the pause-queue scanner each tick's own cycle when two ticks start back to back", async () => {
    const first = startTick();
    const second = startTick();
    await Promise.all([first, second]);

    const cycles = vi.mocked(scanPauseQueue).mock.calls.map(([cycle]) => cycle);
    expect(cycles).toEqual([ticksStarted - 1, ticksStarted]);
  });

  it('runs the cadence passes only on ticks whose cycle is a multiple of the cadence when ticks do not overlap', async () => {
    await advanceUntilCadenceIn(1);
    const runs: string[][] = [];
    for (let tick = 0; tick < 2 * CADENCE; tick += 1) {
      const ran: string[] = [];
      await startTick(recordingPasses(ran));
      runs.push(ran);
    }

    expect(runs).toEqual(Array.from({ length: 2 * CADENCE }, (_, tick) => (tick % CADENCE === 0 ? ALL_PASSES : [])));
  });

  it('falls back to the launch-boundary passes, which are absent when the module is imported, when a tick is given none', async () => {
    await advanceUntilCadenceIn(1);

    await startTick();

    ['promotionProposalPass', 'perIssueScenarioSweep', 'promotionDecisionPass', 'regressionAuditDecisionPass', 'docsIndexSweep'].forEach((name) => {
      expect(log).toHaveBeenCalledWith(`${name}: no launch GitContext available — skipping pass`, 'warn');
    });
  });
});
