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

import { classifyAndSpawnWorkflow, persistInferredLabel } from '../webhookGatekeeper';
import { classifyIssueForTrigger } from '../../core/issueClassifier';
import { REPO_INFO, TARGET_ARGS, makeBoundary } from './webhookGatekeeperFixtures';

function spawnedScripts(): string[] {
  return (spawnMock.mock.calls as unknown as unknown[][]).flatMap((call) => (call[1] as string[]) ?? []);
}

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
