/**
 * `checkAndTrigger` with the real issue filter, gatekeeper and Opt-Out module against an in-memory tracker. The boundary
 * names a repository other than the cron's own identity, so both sides of the Opt-Out record must use the boundary's.
 * `processedSpawns` and that record are module state, so every test has its own issue number.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('child_process')>()),
  spawn: vi.fn(() => ({ unref: vi.fn() })),
}));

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

vi.mock('../../forge/linkedPrDetector', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../forge/linkedPrDetector')>()),
  fetchLinkedPRs: vi.fn(() => []),
}));

vi.mock('../../forge/prCommentDetector', () => ({ hasUnaddressedComments: vi.fn(() => false) }));

vi.mock('../../forge/workflowCommentsBase', () => ({ isAdwRunningForIssue: vi.fn(() => Promise.resolve(false)) }));

vi.mock('../../core/issueClassifier', () => ({
  classifyIssueForTrigger: vi.fn(),
  classifyGitHubIssue: vi.fn(),
  getWorkflowScript: vi.fn(() => 'adws/adwSdlc.tsx'),
}));

vi.mock('../../core/workflowCommentParsing', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../core/workflowCommentParsing')>();
  return { ...actual, isCancelComment: vi.fn(() => false) };
});

vi.mock('../cronProcessGuard', () => ({
  registerAndGuard: vi.fn(() => true),
  isCronAliveForRepo: vi.fn(() => false),
}));

vi.mock('../../core/hungOrchestratorDetector', () => ({ findHungOrchestrators: vi.fn(() => []) }));

vi.mock('../../core/agentState', () => ({
  AgentStateManager: {
    readTopLevelState: vi.fn(() => null),
    writeTopLevelState: vi.fn(),
  },
}));

vi.mock('../pauseQueueScanner', () => ({ scanPauseQueue: vi.fn(() => Promise.resolve()) }));

vi.mock('../devServerJanitor', () => ({ runJanitorPass: vi.fn(() => Promise.resolve()) }));

vi.mock('../deviceJanitor', () => ({ runDeviceJanitorPass: vi.fn(() => Promise.resolve()) }));

vi.mock('../cancelHandler', () => ({ handleCancelDirective: vi.fn() }));

vi.mock('../continueHandler', () => ({
  handleContinueDirective: vi.fn(() => false),
  buildContinueHandlerDeps: vi.fn(() => ({ readTopLevelState: vi.fn(), writeTopLevelState: vi.fn(), now: vi.fn() })),
}));

vi.mock('../issueEligibility', () => ({ checkIssueEligibility: vi.fn(() => Promise.resolve({ eligible: true })) }));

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

vi.mock('../scanAuthQueue', () => ({ scanAuthQueue: vi.fn(() => Promise.resolve(0)) }));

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
  };
});

import { spawn } from 'child_process';
import { checkAndTrigger } from '../trigger_cron';
import { checkIssueEligibility } from '../issueEligibility';
import { evaluateCandidate } from '../takeoverHandler';
import { classifyIssueForTrigger } from '../../core/issueClassifier';
import { AgentStateManager } from '../../core/agentState';
import type { LaunchBoundary } from '../../core';
import type { AgentState } from '../../types/agentTypes';

const BOUNDARY_REPO = { owner: 'boundary-owner', repo: 'boundary-repo' };
/** Past the cron's grace period. */
const AN_HOUR_MS = 60 * 60 * 1000;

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

/** One open issue, whose labels and comments a test may change between ticks. */
function makeTracker(issueNumber: number, { labels = [] as string[], refusesLabels = false } = {}) {
  const issue = { labels, comments: [] as { body: string }[] };
  const openedAt = new Date(Date.now() - AN_HOUR_MS).toISOString();
  return {
    issue,
    listIssues: vi.fn(() => [{
      number: issueNumber,
      title: `Issue ${issueNumber}`,
      body: '',
      comments: [...issue.comments],
      createdAt: openedAt,
      updatedAt: openedAt,
      labels: issue.labels.map((name) => ({ name })),
    }]),
    fetchLabels: vi.fn(() => [...issue.labels]),
    applyLabel: vi.fn((_issueNumber: number, label: string) => {
      if (refusesLabels) throw new Error('HTTP 403');
      issue.labels = [...issue.labels, label];
    }),
    commentOnIssue: vi.fn(),
  };
}

function tickOn(tracker: ReturnType<typeof makeTracker>): () => Promise<void> {
  const boundary = { repoId: BOUNDARY_REPO, providers: { issueTracker: tracker, codeHost: {} } } as unknown as LaunchBoundary;
  return () => checkAndTrigger(boundary);
}

/** The argv of each orchestrator launch. */
function launches(): string[][] {
  return (vi.mocked(spawn).mock.calls as unknown as [string, string[]][]).map(([, args]) => args);
}

function expectOneLaunchFor(issueNumber: number): void {
  expect(launches()).toHaveLength(1);
  expect(launches()[0]).toEqual(expect.arrayContaining([expect.stringContaining('adwSdlc.tsx'), String(issueNumber)]));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(evaluateCandidate).mockReturnValue({ kind: 'spawn_fresh' });
  vi.mocked(classifyIssueForTrigger).mockResolvedValue({ outcome: 'opt_out', success: true });
  vi.mocked(AgentStateManager.readTopLevelState).mockReturnValue(null);
});

describe('checkAndTrigger — an Opt-Out from Classification', () => {
  it('labels a fresh unlabelled issue adw:none, posts no comment and starts no orchestrator when Classification answers Opt-Out', async () => {
    const tracker = makeTracker(1201);

    await tickOn(tracker)();

    expect(tracker.applyLabel).toHaveBeenCalledExactlyOnceWith(1201, 'adw:none');
    expect(tracker.commentOnIssue).not.toHaveBeenCalled();
    expect(launches()).toEqual([]);
  });

  it('does not classify the issue again on two later ticks when the label could not be written', async () => {
    const tracker = makeTracker(1202, { refusesLabels: true });
    const tick = tickOn(tracker);

    await tick();
    await tick();
    await tick();

    expect(classifyIssueForTrigger).toHaveBeenCalledTimes(1);
    expect(launches()).toEqual([]);
  });

  it('never sends an issue listed with adw:none to the classifier', async () => {
    const tracker = makeTracker(1203, { labels: ['adw:none'] });

    await tickOn(tracker)();

    expect(classifyIssueForTrigger).not.toHaveBeenCalled();
    expect(launches()).toEqual([]);
  });

  it.each([
    ['was written', 1204, false],
    ['could not be written', 1205, true],
  ])('launches the issue on a later tick, without classifying it again, once a person labels it adw:feature (adw:none %s)', async (_case, issueNumber, refusesLabels) => {
    const tracker = makeTracker(issueNumber, { refusesLabels });
    const tick = tickOn(tracker);
    await tick();

    tracker.issue.labels = ['adw:feature'];
    await tick();

    expect(classifyIssueForTrigger).toHaveBeenCalledTimes(1);
    expectOneLaunchFor(issueNumber);
  });

  it.each([
    ['was written', 1206, false],
    ['could not be written', 1207, true],
  ])('a tick that listed the issue before an overlapping tick opted it out does not classify it again, and a later relabel still launches it (adw:none %s)', async (_case, issueNumber, refusesLabels) => {
    const tracker = makeTracker(issueNumber, { refusesLabels });
    const tick = tickOn(tracker);
    const started = gate();
    const release = gate();
    vi.mocked(checkIssueEligibility).mockImplementationOnce(async () => {
      started.open();
      await release.opened;
      return { eligible: true };
    });

    const earlierTick = tick();
    await started.opened;
    await tick();
    release.open();
    await earlierTick;

    expect(classifyIssueForTrigger).toHaveBeenCalledTimes(1);

    tracker.issue.labels = ['adw:feature'];
    await tick();

    expect(classifyIssueForTrigger).toHaveBeenCalledTimes(1);
    expectOneLaunchFor(issueNumber);
  });

  it('still takes over an abandoned issue whose Opt-Out it remembers', async () => {
    const tracker = makeTracker(1208, { refusesLabels: true });
    const tick = tickOn(tracker);
    await tick();
    tracker.issue.comments = [{ body: '**ADW ID:** `adw-prior`' }];
    vi.mocked(AgentStateManager.readTopLevelState).mockReturnValue({ adwId: 'adw-prior', issueNumber: 1208, workflowStage: 'abandoned' } as AgentState);
    vi.mocked(evaluateCandidate).mockReturnValue({ kind: 'take_over_adwId', adwId: 'adw-prior', derivedStage: 'abandoned' });

    await tick();

    expect(classifyIssueForTrigger).toHaveBeenCalledTimes(1);
    expectOneLaunchFor(1208);
    expect(launches()[0]).toContain('adw-prior');
  });

  it('control: an issue classified as an Issue Type is launched once, not again by the next tick, and gets no label', async () => {
    vi.mocked(classifyIssueForTrigger).mockResolvedValue({ outcome: 'issue_type', issueType: '/feature', success: true });
    const tracker = makeTracker(1209);
    const tick = tickOn(tracker);

    await tick();
    await tick();

    expect(classifyIssueForTrigger).toHaveBeenCalledTimes(1);
    expectOneLaunchFor(1209);
    expect(tracker.applyLabel).not.toHaveBeenCalled();
  });
});
