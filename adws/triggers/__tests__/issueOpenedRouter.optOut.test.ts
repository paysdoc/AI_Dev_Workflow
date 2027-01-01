/**
 * The `issues.opened` route wired to the real `classifyAndSpawnWorkflow`: only the classifier and what would leave the
 * process are mocked.
 */

import { describe, it, expect, vi } from 'vitest';

const { spawnMock, releaseIssueSpawnLockMock } = vi.hoisted(() => ({
  spawnMock: vi.fn(() => ({ unref: () => {} })),
  releaseIssueSpawnLockMock: vi.fn(),
}));

vi.mock('child_process', () => ({ spawn: spawnMock }));
vi.mock('../issueDependencies', () => ({ parseDependencies: vi.fn() }));
vi.mock('../../forge/workflowCommentsBase', () => ({ isAdwRunningForIssue: vi.fn(() => Promise.resolve(false)) }));
vi.mock('../takeoverHandler', () => ({ evaluateCandidate: vi.fn(() => ({ kind: 'spawn_fresh' })) }));
vi.mock('../spawnGate', () => ({ releaseIssueSpawnLock: releaseIssueSpawnLockMock }));
vi.mock('../../core/authGate', () => ({ readAuthGate: vi.fn(() => null) }));
vi.mock('../issueEligibility', () => ({ checkIssueEligibility: vi.fn() }));
vi.mock('../../core', () => ({
  log: vi.fn(),
  generateAdwId: vi.fn(() => 'gen-adw-id'),
  REPO_ROOT: '/repo',
  LOGS_DIR: '/logs',
}));
vi.mock('../../core/issueClassifier', () => ({
  classifyIssueForTrigger: vi.fn(() => Promise.resolve({ outcome: 'opt_out', success: true })),
  getWorkflowScript: vi.fn(() => 'adws/adwSdlc.tsx'),
}));
vi.mock('../../core/agentState', () => ({
  AgentStateManager: { readTopLevelState: vi.fn(() => null) },
}));

import { buildDefaultIssueOpenedRouterDeps, routeIssueOpened } from '../issueOpenedRouter';
import { Platform } from '@paysdoc/devplatform';
import type { IssueTracker } from '@paysdoc/devplatform';
import type { LaunchBoundary } from '../../core';

const REPO_INFO = { owner: 'acme', repo: 'widgets', platform: Platform.GitHub };

describe('routeIssueOpened with an Opt-Out from Classification', () => {
  it('issues.opened, unlabelled, Classification answers Opt-Out: the route applies adw:none through the real gatekeeper, posts no comment, spawns no orchestrator and reports opted_out_by_classification', async () => {
    const issueTracker = {
      fetchLabels: vi.fn(() => []),
      fetchIssue: vi.fn(),
      applyLabel: vi.fn(),
      commentOnIssue: vi.fn(),
    } as unknown as IssueTracker;
    const boundary = { repoId: REPO_INFO, providers: { issueTracker } } as unknown as LaunchBoundary;
    const deps = { ...buildDefaultIssueOpenedRouterDeps(boundary), checkEligibility: vi.fn().mockResolvedValue({ eligible: true }) };

    const result = await routeIssueOpened(
      { issueNumber: 71, issueBody: 'body', issueTitle: 'PRD: Reporting', labelNames: [], boundary, targetRepoArgs: [] },
      deps,
    );

    expect(result.status).toBe('opted_out_by_classification');
    expect(issueTracker.applyLabel).toHaveBeenCalledExactlyOnceWith(71, 'adw:none');
    expect(issueTracker.commentOnIssue).not.toHaveBeenCalled();
    expect(spawnMock).not.toHaveBeenCalled();
    expect(releaseIssueSpawnLockMock).toHaveBeenCalledWith(REPO_INFO, 71);
  });
});
