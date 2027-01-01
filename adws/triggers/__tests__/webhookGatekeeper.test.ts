/**
 * The #UPG tracking issue carries the adw:upgrade label. It must be routed directly to
 * adwUpgrade.tsx and must NEVER reach evaluateCandidate / the normal classifier — otherwise
 * the classifier reads its title, mislabels it as a chore, and re-enters the upgrade gate on
 * the issue that represents the upgrade itself (loop/crash/runaway).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// vi.mock factories are hoisted above the module body, so any mock fns they reference must
// be created via vi.hoisted (also hoisted) rather than as plain top-level consts.
const { spawnMock, evaluateCandidateMock, releaseIssueSpawnLockMock, isAdwRunningForIssueMock } = vi.hoisted(() => ({
  spawnMock: vi.fn(() => ({ unref: () => {} })),
  evaluateCandidateMock: vi.fn(),
  releaseIssueSpawnLockMock: vi.fn(),
  isAdwRunningForIssueMock: vi.fn(() => Promise.resolve(false)),
}));

vi.mock('child_process', () => ({ spawn: spawnMock }));
vi.mock('../issueDependencies', () => ({ parseDependencies: vi.fn() }));
vi.mock('../../forge/workflowCommentsBase', () => ({ isAdwRunningForIssue: isAdwRunningForIssueMock }));
vi.mock('../takeoverHandler', () => ({ evaluateCandidate: evaluateCandidateMock }));
vi.mock('../spawnGate', () => ({ releaseIssueSpawnLock: releaseIssueSpawnLockMock }));
vi.mock('../../core/authGate', () => ({ readAuthGate: vi.fn(() => null) }));
vi.mock('../../core', () => ({
  log: vi.fn(),
  generateAdwId: vi.fn(() => 'gen-adw-id'),
  REPO_ROOT: '/repo',
  LOGS_DIR: '/logs',
}));
vi.mock('../../core/issueClassifier', () => ({
  classifyIssueForTrigger: vi.fn(() => Promise.resolve({ issueType: '/chore', success: true, adwId: undefined })),
  getWorkflowScript: vi.fn(() => 'adws/adwChore.tsx'),
}));
vi.mock('../../core/agentState', () => ({
  AgentStateManager: { readTopLevelState: vi.fn(() => null) },
}));

import { classifyAndSpawnWorkflow, closeAbandonedDependents, persistInferredLabel, spawnDetached } from '../webhookGatekeeper';
import { parseDependencies } from '../issueDependencies';
import { classifyIssueForTrigger } from '../../core/issueClassifier';
import { Platform } from '@paysdoc/devplatform';
import type { LaunchBoundary } from '../../core';
import type { IssueTracker } from '@paysdoc/devplatform';

const REPO_INFO = { owner: 'acme', repo: 'target', platform: Platform.GitHub };
const TARGET_ARGS = ['--target-repo', 'acme/target'];

function spawnedScripts(): string[] {
  return (spawnMock.mock.calls as unknown as unknown[][]).flatMap((call) => (call[1] as string[]) ?? []);
}

function makeBoundary(overrides: Partial<Pick<IssueTracker, 'fetchLabels' | 'listIssues' | 'closeIssue' | 'applyLabel' | 'fetchIssue' | 'commentOnIssue'>> = {}): LaunchBoundary {
  const issueTracker = {
    fetchLabels: vi.fn(() => [] as readonly string[]),
    listIssues: vi.fn(() => []),
    closeIssue: vi.fn(async () => true),
    applyLabel: vi.fn(),
    fetchIssue: vi.fn(),
    commentOnIssue: vi.fn(),
    ...overrides,
  } as unknown as IssueTracker;
  return { repoId: REPO_INFO, providers: { issueTracker } } as unknown as LaunchBoundary;
}

describe('classifyAndSpawnWorkflow — adw:upgrade short-circuit (Bug C′)', () => {
  beforeEach(() => {
    spawnMock.mockClear();
    evaluateCandidateMock.mockClear();
    releaseIssueSpawnLockMock.mockClear();
  });

  it('routes an adw:upgrade issue to adwUpgrade.tsx and never calls evaluateCandidate', async () => {
    const boundary = makeBoundary({ fetchLabels: vi.fn(() => ['adw:upgrade']) });

    await classifyAndSpawnWorkflow(132, boundary, TARGET_ARGS);

    expect(boundary.providers.issueTracker.fetchLabels).toHaveBeenCalledWith(132);
    expect(spawnedScripts().some((a) => a.endsWith('adws/adwUpgrade.tsx'))).toBe(true);
    expect(spawnedScripts()).toContain('132');
    expect(evaluateCandidateMock).not.toHaveBeenCalled();
    expect(releaseIssueSpawnLockMock).toHaveBeenCalledWith(REPO_INFO, 132);
  });

  it('does NOT spawn a normal workflow script for an adw:upgrade issue', async () => {
    const boundary = makeBoundary({ fetchLabels: vi.fn(() => ['adw:upgrade']) });

    await classifyAndSpawnWorkflow(132, boundary, TARGET_ARGS);

    expect(spawnedScripts().some((a) => a.endsWith('adws/adwChore.tsx'))).toBe(false);
    expect(spawnedScripts().some((a) => a.endsWith('adws/adwSdlc.tsx'))).toBe(false);
  });

  it('falls through to evaluateCandidate for a non-upgrade issue', async () => {
    const boundary = makeBoundary({ fetchLabels: vi.fn(() => []) });
    evaluateCandidateMock.mockReturnValue({ kind: 'skip_terminal', terminalStage: 'completed' });

    await classifyAndSpawnWorkflow(200, boundary, TARGET_ARGS);

    expect(evaluateCandidateMock).toHaveBeenCalledTimes(1);
    expect(spawnedScripts().some((a) => a.endsWith('adws/adwUpgrade.tsx'))).toBe(false);
  });
});

describe('classifyAndSpawnWorkflow — adw:none wins on every spawn path', () => {
  beforeEach(() => {
    spawnMock.mockClear();
    releaseIssueSpawnLockMock.mockClear();
    evaluateCandidateMock.mockReset();
    vi.mocked(classifyIssueForTrigger).mockClear();
  });

  it('comment path: spawns nothing, evaluates no candidate, spends no classification and releases no lock', async () => {
    const boundary = makeBoundary({ fetchLabels: vi.fn(() => ['adw:none']) });

    await classifyAndSpawnWorkflow(41, boundary, TARGET_ARGS);

    expect(spawnMock).not.toHaveBeenCalled();
    expect(evaluateCandidateMock).not.toHaveBeenCalled();
    expect(classifyIssueForTrigger).not.toHaveBeenCalled();
    expect(releaseIssueSpawnLockMock).not.toHaveBeenCalled();
  });

  it('dependency-closure path: adw:none beats a classification label', async () => {
    const boundary = makeBoundary({ fetchLabels: vi.fn(() => ['adw:bug', 'adw:none']) });

    await classifyAndSpawnWorkflow(41, boundary, TARGET_ARGS);

    expect(spawnMock).not.toHaveBeenCalled();
    expect(evaluateCandidateMock).not.toHaveBeenCalled();
  });

  it('issues.opened path: a precomputed classification does not get past adw:none', async () => {
    const boundary = makeBoundary({ fetchLabels: vi.fn(() => ['adw:bug', 'adw:none']) });

    await classifyAndSpawnWorkflow(42, boundary, TARGET_ARGS, undefined, undefined, {
      precomputedClassification: '/bug',
      issueTitle: 'Fix login',
    });

    expect(spawnMock).not.toHaveBeenCalled();
    expect(evaluateCandidateMock).not.toHaveBeenCalled();
  });

  it('cron path: spawns nothing and releases the spawn lock the cron took for the issue', async () => {
    const boundary = makeBoundary({ fetchLabels: vi.fn(() => ['adw:chore', 'adw:none']) });

    await classifyAndSpawnWorkflow(43, boundary, TARGET_ARGS, 'adw-prior', { kind: 'spawn_fresh' }, {
      precomputedClassification: '/chore',
      issueTitle: 'Bump deps',
    });

    expect(spawnMock).not.toHaveBeenCalled();
    expect(releaseIssueSpawnLockMock).toHaveBeenCalledWith(REPO_INFO, 43);
  });

  it('does not route an adw:upgrade issue to adwUpgrade when it also carries adw:none', async () => {
    const boundary = makeBoundary({ fetchLabels: vi.fn(() => ['adw:upgrade', 'adw:none']) });

    await classifyAndSpawnWorkflow(44, boundary, TARGET_ARGS);

    expect(spawnMock).not.toHaveBeenCalled();
  });

  it('control: an issue without adw:none still spawns, reading its labels once', async () => {
    const boundary = makeBoundary({ fetchLabels: vi.fn(() => ['adw:bug']) });
    evaluateCandidateMock.mockReturnValue({ kind: 'spawn_fresh' });

    await classifyAndSpawnWorkflow(45, boundary, TARGET_ARGS);

    expect(spawnedScripts().some((a) => a.endsWith('adws/adwChore.tsx'))).toBe(true);
    expect(boundary.providers.issueTracker.fetchLabels).toHaveBeenCalledTimes(1);
  });
});

describe('classifyAndSpawnWorkflow — an Opt-Out from Classification starts nothing', () => {
  beforeEach(() => {
    spawnMock.mockClear();
    releaseIssueSpawnLockMock.mockClear();
    isAdwRunningForIssueMock.mockClear();
    evaluateCandidateMock.mockReset();
    evaluateCandidateMock.mockReturnValue({ kind: 'spawn_fresh' });
    vi.mocked(classifyIssueForTrigger).mockClear();
  });

  function classifierAnswersOptOut(): void {
    vi.mocked(classifyIssueForTrigger).mockResolvedValueOnce({ outcome: 'opt_out', success: true });
  }

  it('issues.opened call shape (persistInferredLabel): writes adw:none, posts no comment, spawns nothing, releases the spawn lock and returns opted_out_by_classification', async () => {
    classifierAnswersOptOut();
    const boundary = makeBoundary();

    const outcome = await classifyAndSpawnWorkflow(61, boundary, TARGET_ARGS, undefined, undefined, { persistInferredLabel: true });

    expect(outcome).toBe('opted_out_by_classification');
    expect(boundary.providers.issueTracker.applyLabel).toHaveBeenCalledExactlyOnceWith(61, 'adw:none');
    expect(boundary.providers.issueTracker.commentOnIssue).not.toHaveBeenCalled();
    expect(spawnMock).not.toHaveBeenCalled();
    expect(releaseIssueSpawnLockMock).toHaveBeenCalledWith(REPO_INFO, 61);
  });

  it('comment and dependency-closure call shape (no label routing): spawns nothing, writes no label, releases the spawn lock and returns opted_out_by_classification', async () => {
    classifierAnswersOptOut();
    const boundary = makeBoundary();

    const outcome = await classifyAndSpawnWorkflow(62, boundary, TARGET_ARGS);

    expect(outcome).toBe('opted_out_by_classification');
    expect(spawnMock).not.toHaveBeenCalled();
    expect(boundary.providers.issueTracker.applyLabel).not.toHaveBeenCalled();
    expect(releaseIssueSpawnLockMock).toHaveBeenCalledWith(REPO_INFO, 62);
  });

  it('cron call shape (existing adwId, precomputed spawn_fresh, no label routing): spawns nothing, writes no label and releases the spawn lock the cron took', async () => {
    classifierAnswersOptOut();
    const boundary = makeBoundary();

    await classifyAndSpawnWorkflow(63, boundary, TARGET_ARGS, 'adw-prior', { kind: 'spawn_fresh' });

    expect(spawnMock).not.toHaveBeenCalled();
    expect(boundary.providers.issueTracker.applyLabel).not.toHaveBeenCalled();
    expect(releaseIssueSpawnLockMock).toHaveBeenCalledWith(REPO_INFO, 63);
  });

  it('a failed adw:none write on issues.opened still spawns nothing, releases the lock and does not throw', async () => {
    classifierAnswersOptOut();
    const boundary = makeBoundary({ applyLabel: vi.fn(() => { throw new Error('gh failed'); }) });

    await expect(
      classifyAndSpawnWorkflow(64, boundary, TARGET_ARGS, undefined, undefined, { persistInferredLabel: true }),
    ).resolves.toBe('opted_out_by_classification');

    expect(spawnMock).not.toHaveBeenCalled();
    expect(releaseIssueSpawnLockMock).toHaveBeenCalledWith(REPO_INFO, 64);
  });

  it('the Opt-Out branch does not consult isAdwRunningForIssue', async () => {
    classifierAnswersOptOut();

    await classifyAndSpawnWorkflow(65, makeBoundary(), TARGET_ARGS);

    expect(isAdwRunningForIssueMock).not.toHaveBeenCalled();
  });

  it('a precomputed classification from a label is never sent to the classifier', async () => {
    const outcome = await classifyAndSpawnWorkflow(66, makeBoundary(), TARGET_ARGS, undefined, undefined, {
      precomputedClassification: '/bug',
      issueTitle: 'Fix login',
    });

    expect(classifyIssueForTrigger).not.toHaveBeenCalled();
    expect(spawnedScripts()).toContain('/bug');
    expect(outcome).toBe('spawned');
  });

  it('control: an Issue Type classification with persistInferredLabel spawns its workflow, writes adw:<type> and returns spawned', async () => {
    const boundary = makeBoundary();

    const outcome = await classifyAndSpawnWorkflow(67, boundary, TARGET_ARGS, undefined, undefined, { persistInferredLabel: true });

    expect(spawnedScripts().some((a) => a.endsWith('adws/adwChore.tsx'))).toBe(true);
    expect(boundary.providers.issueTracker.applyLabel).toHaveBeenCalledExactlyOnceWith(67, 'adw:chore');
    expect(outcome).toBe('spawned');
  });
});

describe('persistInferredLabel', () => {
  it('maps an Opt-Out to adw:none and an Issue Type to its adw:<type> label, and writes nothing without persistInferredLabel', () => {
    const tracker = { applyLabel: vi.fn() };

    persistInferredLabel(1, { outcome: 'opt_out', success: true }, { persistInferredLabel: true }, tracker);
    persistInferredLabel(2, { outcome: 'issue_type', issueType: '/bug', success: true }, { persistInferredLabel: true }, tracker);
    persistInferredLabel(3, { outcome: 'opt_out', success: true }, {}, tracker);
    persistInferredLabel(4, { issueType: '/bug', success: true }, undefined, tracker);

    expect(tracker.applyLabel.mock.calls).toEqual([[1, 'adw:none'], [2, 'adw:bug']]);
  });
});

describe('closeAbandonedDependents — tracker routing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(parseDependencies).mockReturnValue([]);
  });

  it('calls tracker.listIssues with number+body fields', async () => {
    const tracker = { listIssues: vi.fn(() => []), closeIssue: vi.fn(async () => true) } as unknown as Pick<IssueTracker, 'listIssues' | 'closeIssue'>;

    await closeAbandonedDependents(7, tracker);

    expect(tracker.listIssues).toHaveBeenCalledWith({ fields: ['number', 'body'], limit: 100 });
  });

  it('does not throw when listIssues throws', async () => {
    const tracker = {
      listIssues: vi.fn(() => { throw new Error('gh failed'); }),
      closeIssue: vi.fn(async () => true),
    } as unknown as Pick<IssueTracker, 'listIssues' | 'closeIssue'>;

    await expect(closeAbandonedDependents(7, tracker)).resolves.not.toThrow();
  });
});

describe('spawnDetached', () => {
  beforeEach(() => {
    spawnMock.mockClear();
  });

  it('returns the pid of the process it spawned, so a caller can tell later whether the launch is still running', () => {
    spawnMock.mockReturnValueOnce({ pid: 31634, unref: () => {} } as never);

    expect(spawnDetached('bunx', ['tsx', 'adws/adwSdlc.tsx', '148'])).toBe(31634);
  });

  it('returns undefined when the spawn gave the process no pid', () => {
    expect(spawnDetached('bunx', ['tsx', 'adws/adwSdlc.tsx', '148'])).toBeUndefined();
  });
});
