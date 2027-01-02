/**
 * Two initializeWorkflow calls with the same adwId/issueNumber/issueType and a
 * branch-name agent that would return divergent slugs MUST result in exactly
 * one branch being created and the agent being invoked exactly once.
 */

import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';

vi.mock('child_process', () => ({
  execSync: vi.fn().mockReturnValue('abc1234'),
}));

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return {
    ...actual,
    accessSync: vi.fn(), // pre-flight: Claude CLI check — don't throw
  };
});

const mockGitCtx = vi.hoisted(() => ({
  defaultBranch: vi.fn().mockReturnValue('main'),
  mergeLatestFromDefaultBranch: vi.fn(),
  fetchAndResetToRemote: vi.fn(),
  ensureWorktree: vi.fn().mockReturnValue('/tmp/fake-worktree'),
  getWorktreeForBranch: vi.fn().mockReturnValue(null),
  copyEnvToWorktree: vi.fn(),
  findWorktreeForIssue: vi.fn().mockReturnValue(null),
  headShort: vi.fn().mockReturnValue('abc1234'),
  hasUncommittedChanges: vi.fn().mockReturnValue(false),
  show: vi.fn(),
}));

vi.mock('../../core/issueRecord', () => ({
  fetchIssueRecord: vi.fn(),
}));

vi.mock('../../core/workflowCommentParsing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../core/workflowCommentParsing')>()),
  detectRecoveryState: vi.fn(),
}));

vi.mock('../../core/githubAppAuth', () => ({
  isGitHubAppConfigured: vi.fn().mockReturnValue(false),
  getInstallationToken: vi.fn(),
}));

vi.mock('../../core/environment', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../core/environment')>();
  return {
    ...actual,
    GITHUB_PAT: undefined,
  };
});

vi.mock('../../vcs', () => ({}));

// This file mocks child_process, which breaks the macOS `ps` read, so the start time is pinned.
vi.mock('../../core/processLiveness', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../core/processLiveness')>()),
  getProcessStartTime: vi.fn(),
}));

// A real lock file would be taken under the Vitest worker's pid and refuse the next test that initialises the same issue.
vi.mock('../../triggers/spawnGate', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../triggers/spawnGate')>()),
  acquireIssueSpawnLock: vi.fn(),
  readSpawnLockRecord: vi.fn(),
  releaseIssueSpawnLock: vi.fn(),
}));

vi.mock('../branchIdentityFallback', () => ({
  findExistingBranchForIssue: vi.fn().mockReturnValue(null),
  recoverAdwIdForBranch: vi.fn().mockReturnValue(null),
  buildDefaultBranchIdentityFallbackDeps: vi.fn().mockReturnValue({
    listCandidateBranches: vi.fn().mockReturnValue([]),
    listAdwIds: vi.fn().mockReturnValue([]),
    readTopLevelState: vi.fn().mockReturnValue(null),
  }),
}));

vi.mock('../../core/workspaceBinding', () => ({
  bindWorkspaceContext: vi.fn().mockReturnValue(undefined),
}));

// Real implementation by default (preserves existing tests' behaviour exactly);
// individual tests override via mockReturnValueOnce/mockImplementationOnce to
// assert the boundary-providers passthrough deterministically.
vi.mock('../../core/launchGitContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../core/launchGitContext')>();
  return {
    ...actual,
    buildLaunchBoundary: vi.fn(actual.buildLaunchBoundary),
  };
});

vi.mock('../../core/issueClassifier', () => ({
  classifyGitHubIssue: vi.fn(),
}));

vi.mock('../../core/orchestratorLib', () => ({
  deriveOrchestratorScript: vi.fn().mockReturnValue('adwSdlc.tsx'),
}));

vi.mock('../worktreeSetup', () => ({
  copyClaudeAssetsToWorktree: vi.fn(),
  ensureGitignoreEntry: vi.fn(),
  ensureGitignoreEntries: vi.fn(),
  ignoreSpecsInWorktree: vi.fn(),
}));

vi.mock('../../core/targetRepoManager', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../core/targetRepoManager')>()),
  ensureTargetRepoWorkspace: vi.fn().mockReturnValue('/tmp/fake-target-workspace'),
}));

vi.mock('../phaseCommentHelpers', () => ({
  postIssueStageComment: vi.fn(),
}));

vi.mock('../upgradeGate', () => ({
  runUpgradeGate: vi.fn().mockResolvedValue({ action: 'proceed' }),
  buildDefaultUpgradeGateDeps: vi.fn(),
}));

// The worktree below has no .adw/, so the real gate would park. Each test that wants the real one says so.
vi.mock('../applicationTypeGate', async (importOriginal) => {
  const { APPLICATION_TYPE_PROFILES } = await import('../../core/applicationType');
  return {
    ...(await importOriginal<typeof import('../applicationTypeGate')>()),
    runApplicationTypeGate: vi.fn((_config: unknown, projectConfig: ProjectConfig) => ({ projectConfig, applicationProfile: APPLICATION_TYPE_PROFILES.cli })),
    buildApplicationTypeGateDeps: vi.fn(() => ({})),
  };
});

vi.mock('../../core/projectConfig', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../core/projectConfig')>();
  return { ...actual, loadProjectConfig: vi.fn(actual.loadProjectConfig) };
});

vi.mock('../../core/portAllocator', () => ({
  allocateRandomPort: vi.fn().mockResolvedValue(3000),
  isPortAvailable: vi.fn().mockResolvedValue(true),
}));

vi.mock('../../agents', () => ({
  runGenerateBranchNameAgent: vi.fn(),
  // Satisfy any other exports that workflowInit or its transitive deps reference
  runCommitAgent: vi.fn(),
}));

import { initializeWorkflow } from '../workflowInit';
import { AgentStateManager } from '../../core/agentState';
import { AGENTS_STATE_DIR, LOGS_DIR } from '../../core/config';
import { getLogAdwId, resetLogAdwId } from '../../core/logger';
import { getProcessStartTime } from '../../core/processLiveness';
import { acquireIssueSpawnLock, readSpawnLockRecord } from '../../triggers/spawnGate';
import { accessSync, existsSync, readFileSync, rmSync } from 'fs';
import { join } from 'path';
import { runGenerateBranchNameAgent } from '../../agents';
import { fetchIssueRecord } from '../../core/issueRecord';
import { detectRecoveryState } from '../../core/workflowCommentParsing';
import { classifyGitHubIssue } from '../../core/issueClassifier';
import { bindWorkspaceContext } from '../../core/workspaceBinding';
import { buildLaunchBoundary } from '../../core/launchGitContext';
import type { LaunchBoundary } from '../../core/launchGitContext';
import { allocateRandomPort } from '../../core/portAllocator';
import { APPLICATION_TYPE_PROFILES } from '../../core/applicationType';
import { getDefaultProjectConfig, loadProjectConfig, type ProjectConfig } from '../../core/projectConfig';
import { runApplicationTypeGate, buildApplicationTypeGateDeps } from '../applicationTypeGate';
import { copyClaudeAssetsToWorktree, ignoreSpecsInWorktree } from '../worktreeSetup';
import { Platform } from '@paysdoc/devplatform';
import { ExitSignal } from './applicationTypeGate.helpers';

const mockAgent = vi.mocked(runGenerateBranchNameAgent);
const mockCopyClaudeAssets = vi.mocked(copyClaudeAssetsToWorktree);
const mockIgnoreSpecs = vi.mocked(ignoreSpecsInWorktree);
const mockGate = vi.mocked(runApplicationTypeGate);
const mockBuildGateDeps = vi.mocked(buildApplicationTypeGateDeps);
const mockLoadProjectConfig = vi.mocked(loadProjectConfig);
const mockAllocateRandomPort = vi.mocked(allocateRandomPort);
const mockFetchIssue = vi.mocked(fetchIssueRecord);
const mockDetectRecovery = vi.mocked(detectRecoveryState);
const mockClassify = vi.mocked(classifyGitHubIssue);
const mockBindWorkspaceContext = vi.mocked(bindWorkspaceContext);
const mockBuildLaunchBoundary = vi.mocked(buildLaunchBoundary);

function makeFakeBoundary(owner: string, repo: string): LaunchBoundary {
  const repoId = { owner, repo, platform: Platform.GitHub };
  const providers = {
    issueTracker: {},
    codeHost: { getDefaultBranch: vi.fn().mockReturnValue('main') },
    boardManager: {},
  };
  return {
    gitContext: { owner, repo, ...mockGitCtx } as unknown as LaunchBoundary['gitContext'],
    repoId,
    providers,
  } as unknown as LaunchBoundary;
}

const BASE_ADW_ID = `test-wfinit-${Date.now()}`;
const ISSUE_NUMBER = 9000;
const FAKE_WORKTREE_PATH = '/tmp/fake-worktree';

const fakeIssue = {
  id: String(ISSUE_NUMBER),
  number: ISSUE_NUMBER,
  title: 'Test issue',
  body: '',
  state: 'open',
  author: 'test',
  labels: [],
  comments: [],
  createdAt: '',
  url: '',
};

const baseAgentResult = {
  success: true,
  output: '',
  sessionId: 'test-session',
  totalCostUsd: 0,
  modelUsage: {},
};

const nullRecoveryState = {
  lastCompletedStage: null,
  adwId: null,
  branchName: null,
  planPath: null,
  prUrl: null,
  canResume: false,
};

function cleanupAdwId(adwId: string) {
  const dir = join(AGENTS_STATE_DIR, adwId);
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
}

beforeEach(() => {
  // Clear call history for all mocks so counts don't accumulate across tests,
  // and reset mockAgent's once-queue so unconsumed entries from one test don't
  // leak into the next (e.g. test 1 adds branchA+branchB but only consumes branchA).
  vi.clearAllMocks();
  mockAgent.mockReset();
  mockFetchIssue.mockResolvedValue(fakeIssue as never);
  mockDetectRecovery.mockReturnValue(nullRecoveryState);
  mockClassify.mockResolvedValue({ issueType: '/feature', success: true } as never);
  mockGitCtx.getWorktreeForBranch.mockReturnValue(null);
  mockGitCtx.findWorktreeForIssue.mockReturnValue(null);
  mockGitCtx.ensureWorktree.mockReturnValue(FAKE_WORKTREE_PATH);
  mockBuildLaunchBoundary.mockReturnValue(makeFakeBoundary('test-owner', 'test-repo'));
  // Re-armed here because the tests run initializeWorkflow twice for one issue in one process, and a refusal one test set must not reach the next.
  vi.mocked(acquireIssueSpawnLock).mockReturnValue(true);
  vi.mocked(readSpawnLockRecord).mockReturnValue(null);
});

describe('initializeWorkflow determinism — criterion 3 (issue #524)', () => {
  const adwId = `${BASE_ADW_ID}-c3`;

  afterEach(() => cleanupAdwId(adwId));

  it(
    'calls the branch-name agent exactly once across two initialisations with the same adwId',
    async () => {
      const branchA = 'feature-issue-9000-slug-alpha';
      const branchB = 'feature-issue-9000-slug-beta'; // would be returned on second call
      mockAgent
        .mockResolvedValueOnce({ ...baseAgentResult, branchName: branchA })
        .mockResolvedValueOnce({ ...baseAgentResult, branchName: branchB });

      await initializeWorkflow(ISSUE_NUMBER, adwId, 'orchestrator', { issueType: '/feature' });
      await initializeWorkflow(ISSUE_NUMBER, adwId, 'orchestrator', { issueType: '/feature' });

      // Agent must be invoked at most once — the second call uses the persisted name.
      expect(mockAgent).toHaveBeenCalledTimes(1);
    },
  );

  it(
    'both initialisations return the branch name from the first agent call',
    async () => {
      const adwId2 = `${BASE_ADW_ID}-c3b`;
      afterEach(() => cleanupAdwId(adwId2));
      try {
        const branchA = 'feature-issue-9000-slug-first';
        const branchB = 'feature-issue-9000-slug-second';
        mockAgent
          .mockResolvedValueOnce({ ...baseAgentResult, branchName: branchA })
          .mockResolvedValueOnce({ ...baseAgentResult, branchName: branchB });

        const cfg1 = await initializeWorkflow(ISSUE_NUMBER, adwId2, 'orchestrator', { issueType: '/feature' });
        const cfg2 = await initializeWorkflow(ISSUE_NUMBER, adwId2, 'orchestrator', { issueType: '/feature' });

        expect(cfg1.branchName).toBe(branchA);
        expect(cfg2.branchName).toBe(branchA);
      } finally {
        cleanupAdwId(adwId2);
      }
    },
  );

  it(
    'top-level state records branchName from the first agent call',
    async () => {
      const adwId3 = `${BASE_ADW_ID}-c3c`;
      try {
        const branchA = 'feature-issue-9000-slug-state';
        const branchB = 'feature-issue-9000-slug-state-different';
        mockAgent
          .mockResolvedValueOnce({ ...baseAgentResult, branchName: branchA })
          .mockResolvedValueOnce({ ...baseAgentResult, branchName: branchB });

        await initializeWorkflow(ISSUE_NUMBER, adwId3, 'orchestrator', { issueType: '/feature' });
        await initializeWorkflow(ISSUE_NUMBER, adwId3, 'orchestrator', { issueType: '/feature' });

        const state = AgentStateManager.readTopLevelState(adwId3);
        expect(state?.branchName).toBe(branchA);
      } finally {
        cleanupAdwId(adwId3);
      }
    },
  );

  it(
    'ensureWorktree is called at most once — only one worktree is created',
    async () => {
      const adwId4 = `${BASE_ADW_ID}-c3d`;
      try {
        const branchA = 'feature-issue-9000-slug-wt';
        const branchB = 'feature-issue-9000-slug-wt-second';
        mockAgent
          .mockResolvedValueOnce({ ...baseAgentResult, branchName: branchA })
          .mockResolvedValueOnce({ ...baseAgentResult, branchName: branchB });
        // Second call finds the worktree already existing via getWorktreeForBranch.
        mockGitCtx.getWorktreeForBranch
          .mockReturnValueOnce(null)
          .mockReturnValueOnce(FAKE_WORKTREE_PATH);

        await initializeWorkflow(ISSUE_NUMBER, adwId4, 'orchestrator', { issueType: '/feature' });
        await initializeWorkflow(ISSUE_NUMBER, adwId4, 'orchestrator', { issueType: '/feature' });

        expect(mockGitCtx.ensureWorktree).toHaveBeenCalledTimes(1);
        expect(mockGitCtx.ensureWorktree).toHaveBeenCalledWith(branchA, 'main');
      } finally {
        cleanupAdwId(adwId4);
      }
    },
  );
});

describe('initializeWorkflow: boundary-providers passthrough to bindWorkspaceContext', () => {
  const adwId = `${BASE_ADW_ID}-boundary`;

  afterEach(() => cleanupAdwId(adwId));

  it('passes the fake boundary and the worktree path to bindWorkspaceContext', async () => {
    const boundary = makeFakeBoundary('test-owner', 'test-repo');
    mockBuildLaunchBoundary.mockReturnValueOnce(boundary);
    mockAgent.mockResolvedValueOnce({ ...baseAgentResult, branchName: 'feature-issue-9000-boundary-match' });

    await initializeWorkflow(ISSUE_NUMBER, adwId, 'orchestrator', { issueType: '/feature' });

    expect(mockBindWorkspaceContext).toHaveBeenCalledTimes(1);
    expect(mockBindWorkspaceContext.mock.calls[0][0]).toBe(boundary);
    expect(mockBindWorkspaceContext.mock.calls[0][1]).toBe(FAKE_WORKTREE_PATH);
  });

  it('reads the issue through the boundary\'s own providers.issueTracker (#844)', async () => {
    const boundary = makeFakeBoundary('test-owner', 'test-repo');
    mockBuildLaunchBoundary.mockReturnValueOnce(boundary);
    mockAgent.mockResolvedValueOnce({ ...baseAgentResult, branchName: 'feature-issue-9000-issue-tracker' });

    await initializeWorkflow(ISSUE_NUMBER, adwId, 'orchestrator', { issueType: '/feature' });

    expect(mockFetchIssue).toHaveBeenCalledWith(boundary.providers.issueTracker, ISSUE_NUMBER);
  });

  it('refuses to mint a second provider set when a caller-supplied repoId names a different repository — bindWorkspaceContext is never reached', async () => {
    const boundary = makeFakeBoundary('test-owner', 'test-repo');
    mockBuildLaunchBoundary.mockReturnValueOnce(boundary);
    mockAgent.mockResolvedValueOnce({ ...baseAgentResult, branchName: 'feature-issue-9000-boundary-mismatch' });

    const cfg = await initializeWorkflow(ISSUE_NUMBER, adwId, 'orchestrator', {
      issueType: '/feature',
      repoId: { owner: 'other-owner', repo: 'other-repo', platform: Platform.GitHub },
    });

    // A contradicting caller-supplied identity is refused (resolveWorkflowProviders throws,
    // caught by initializeWorkflow's surrounding try/catch) rather than served a second,
    // ad-hoc-bound workspace — bindWorkspaceContext is never called and cfg.repoContext
    // falls back to undefined.
    expect(mockBindWorkspaceContext).not.toHaveBeenCalled();
    expect(cfg.repoContext).toBeUndefined();
  });
});

describe('initializeWorkflow: the application-type gate', () => {
  const adwId = `${BASE_ADW_ID}-apptype`;

  beforeEach(() => {
    mockAgent.mockResolvedValue({ ...baseAgentResult, branchName: 'feature-issue-9000-apptype' });
  });

  afterEach(() => cleanupAdwId(adwId));

  it('hands the gate the run, its worktree, its default branch and the config read from that worktree', async () => {
    const loaded = { ...getDefaultProjectConfig(), projectMd: 'read from the worktree' };
    mockLoadProjectConfig.mockReturnValueOnce(loaded);

    const config = await initializeWorkflow(ISSUE_NUMBER, adwId, 'orchestrator', { issueType: '/feature' });

    expect(mockLoadProjectConfig).toHaveBeenCalledWith(FAKE_WORKTREE_PATH);
    expect(mockGate).toHaveBeenCalledTimes(1);
    const [gateConfig, gateProjectConfig] = mockGate.mock.calls[0];
    expect(gateConfig).toMatchObject({
      adwId,
      issueNumber: ISSUE_NUMBER,
      orchestratorStatePath: config.orchestratorStatePath,
      worktreePath: FAKE_WORKTREE_PATH,
      defaultBranch: 'main',
    });
    expect(gateProjectConfig).toBe(loaded);
  });

  it('builds the gate its real dependencies from the launch GitContext', async () => {
    const boundary = makeFakeBoundary('test-owner', 'test-repo');
    mockBuildLaunchBoundary.mockReturnValueOnce(boundary);
    const deps = { marker: 'gate deps' } as unknown as ReturnType<typeof buildApplicationTypeGateDeps>;
    mockBuildGateDeps.mockReturnValueOnce(deps);

    await initializeWorkflow(ISSUE_NUMBER, adwId, 'orchestrator', { issueType: '/feature' });

    expect(mockBuildGateDeps).toHaveBeenCalledWith(boundary.gitContext);
    expect(mockGate.mock.calls[0][2]).toBe(deps);
  });

  it('returns the profile the gate resolved, and the config the gate returned, which a merge can have changed', async () => {
    const reloaded = { ...getDefaultProjectConfig(), applicationType: 'web' };
    mockGate.mockReturnValueOnce({ projectConfig: reloaded, applicationProfile: APPLICATION_TYPE_PROFILES.web });

    const config = await initializeWorkflow(ISSUE_NUMBER, adwId, 'orchestrator', { issueType: '/feature' });

    expect(config.applicationProfile).toBe(APPLICATION_TYPE_PROFILES.web);
    expect(config.projectConfig).toBe(reloaded);
  });

  it('runs the gate before it allocates a port', async () => {
    await initializeWorkflow(ISSUE_NUMBER, adwId, 'orchestrator', { issueType: '/feature' });

    expect(mockAllocateRandomPort).toHaveBeenCalledTimes(1);
    expect(mockGate.mock.invocationCallOrder[0]).toBeLessThan(mockAllocateRandomPort.mock.invocationCallOrder[0]);
  });

  it('allocates no port when the gate stops the run', async () => {
    mockGate.mockImplementationOnce(() => {
      throw new Error('the gate parked the workflow');
    });

    await expect(
      initializeWorkflow(ISSUE_NUMBER, adwId, 'orchestrator', { issueType: '/feature' }),
    ).rejects.toThrow('the gate parked the workflow');

    expect(mockAllocateRandomPort).not.toHaveBeenCalled();
  });
});

describe('initializeWorkflow: a startup failure is written to the orchestrator execution log', () => {
  const adwId = `${BASE_ADW_ID}-startup-failure`;
  const executionLogOf = (id: string) => join(AGENTS_STATE_DIR, id, 'orchestrator', 'execution.log');

  beforeEach(() => resetLogAdwId());

  afterEach(() => {
    cleanupAdwId(adwId);
    resetLogAdwId();
  });

  it('rethrows the startup error and leaves it, with its stack, in agents/<adwId>/<orchestrator>/execution.log', async () => {
    mockFetchIssue.mockRejectedValueOnce(new Error('issue fetch exploded'));

    await expect(
      initializeWorkflow(ISSUE_NUMBER, adwId, 'orchestrator', { issueType: '/feature' }),
    ).rejects.toThrow('issue fetch exploded');

    const log = readFileSync(executionLogOf(adwId), 'utf-8');
    expect(log).toContain('startup failed');
    expect(log).toContain('issue fetch exploded');
  });

  it('records a failed pre-flight check, which throws before any other startup step runs', async () => {
    vi.mocked(accessSync).mockImplementationOnce(() => {
      throw new Error('EACCES: permission denied');
    });

    await expect(
      initializeWorkflow(ISSUE_NUMBER, adwId, 'orchestrator', { issueType: '/feature' }),
    ).rejects.toThrow('Pre-flight check failed');

    expect(readFileSync(executionLogOf(adwId), 'utf-8')).toContain('Pre-flight check failed');
  });

  it('records under the adwId it resolved itself when the caller passed none', async () => {
    mockAgent.mockResolvedValueOnce({ ...baseAgentResult, branchName: 'feature-issue-9000-startup-failure' });
    mockGitCtx.ensureWorktree.mockImplementationOnce(() => {
      throw new Error('worktree exploded');
    });

    await expect(
      initializeWorkflow(ISSUE_NUMBER, null, 'orchestrator', { issueType: '/feature' }),
    ).rejects.toThrow('worktree exploded');

    const resolvedAdwId = getLogAdwId();
    expect(resolvedAdwId).toBeDefined();
    try {
      expect(readFileSync(executionLogOf(resolvedAdwId!), 'utf-8')).toContain('worktree exploded');
    } finally {
      cleanupAdwId(resolvedAdwId!);
      rmSync(join(LOGS_DIR, resolvedAdwId!), { recursive: true, force: true });
    }
  });

  it('writes no log when the failure precedes any adwId, and still rethrows', async () => {
    mockFetchIssue.mockRejectedValueOnce(new Error('issue fetch exploded'));
    const initializeState = vi.spyOn(AgentStateManager, 'initializeState');

    await expect(
      initializeWorkflow(ISSUE_NUMBER, null, 'orchestrator', { issueType: '/feature' }),
    ).rejects.toThrow('issue fetch exploded');

    expect(initializeState).not.toHaveBeenCalled();
    initializeState.mockRestore();
  });
});

describe('initializeWorkflow: a new worktree ignores the plan directory', () => {
  const adwId = `${BASE_ADW_ID}-specs-ignore`;
  const orderOf = (mock: { mock: { invocationCallOrder: number[] } }): number => mock.mock.invocationCallOrder[0];

  beforeEach(() => {
    mockAgent.mockResolvedValue({ ...baseAgentResult, branchName: 'feature-issue-9000-specs-ignore' });
  });

  afterEach(() => cleanupAdwId(adwId));

  it('ignores specs/ once in a newly created local worktree, after the reset that would discard the change', async () => {
    await initializeWorkflow(ISSUE_NUMBER, adwId, 'orchestrator', { issueType: '/feature' });

    expect(mockIgnoreSpecs).toHaveBeenCalledTimes(1);
    expect(mockIgnoreSpecs).toHaveBeenCalledWith(FAKE_WORKTREE_PATH);
    expect(orderOf(mockGitCtx.fetchAndResetToRemote)).toBeLessThan(orderOf(mockIgnoreSpecs));
  });

  it('leaves a local worktree it finds for the branch as it is', async () => {
    mockGitCtx.getWorktreeForBranch.mockReturnValue(FAKE_WORKTREE_PATH);

    await initializeWorkflow(ISSUE_NUMBER, adwId, 'orchestrator', { issueType: '/feature' });

    expect(mockGitCtx.ensureWorktree).not.toHaveBeenCalled();
    expect(mockIgnoreSpecs).not.toHaveBeenCalled();
  });

  it('ignores specs/ once in a newly created worktree of a target repository, right after the Claude assets are copied in', async () => {
    await initializeWorkflow(ISSUE_NUMBER, adwId, 'orchestrator', {
      issueType: '/feature',
      targetRepo: { owner: 'acme', repo: 'widgets', cloneUrl: '' },
    });

    expect(mockIgnoreSpecs).toHaveBeenCalledTimes(1);
    expect(mockIgnoreSpecs).toHaveBeenCalledWith(FAKE_WORKTREE_PATH);
    expect(orderOf(mockCopyClaudeAssets)).toBeLessThan(orderOf(mockIgnoreSpecs));
  });
});

describe('initializeWorkflow: the top-level starting state records its owner', () => {
  const adwId = `${BASE_ADW_ID}-owner`;

  beforeEach(() => {
    mockAgent.mockResolvedValue({ ...baseAgentResult, branchName: 'feature-issue-9000-owner' });
  });

  afterEach(() => cleanupAdwId(adwId));

  it('records this process, its start time and a fresh heartbeat next to the starting stage', async () => {
    vi.mocked(getProcessStartTime).mockReturnValue('start-token');
    const beforeInit = Date.now();

    await initializeWorkflow(ISSUE_NUMBER, adwId, 'orchestrator', { issueType: '/feature' });

    const state = AgentStateManager.readTopLevelState(adwId);
    expect(state?.workflowStage).toBe('starting');
    expect(state?.pid).toBe(process.pid);
    expect(state?.pidStartedAt).toBe('start-token');
    expect(Date.parse(state?.lastSeenAt ?? '')).toBeGreaterThanOrEqual(beforeInit);
  });

  it('never pairs this pid with a previous run\'s start time or heartbeat when it resumes the same adwId', async () => {
    AgentStateManager.writeTopLevelState(adwId, {
      adwId,
      pid: 1,
      pidStartedAt: 'previous-run',
      lastSeenAt: '2026-01-01T00:00:00.000Z',
    });
    vi.mocked(getProcessStartTime).mockReturnValue(null);
    const beforeInit = Date.now();

    await initializeWorkflow(ISSUE_NUMBER, adwId, 'orchestrator', { issueType: '/feature' });

    const state = AgentStateManager.readTopLevelState(adwId);
    expect(state?.pid).toBe(process.pid);
    expect(state?.pidStartedAt).toBeUndefined();
    expect(Date.parse(state?.lastSeenAt ?? '')).toBeGreaterThanOrEqual(beforeInit);
  });

  it('drops the park a previous run left, since a starting run is no longer parked', async () => {
    AgentStateManager.writeTopLevelState(adwId, { adwId, workflowStage: 'phase_timeout', parkReason: 'baseline_red' });

    await initializeWorkflow(ISSUE_NUMBER, adwId, 'orchestrator', { issueType: '/feature' });

    const state = AgentStateManager.readTopLevelState(adwId);
    expect(state?.workflowStage).toBe('starting');
    expect(state).not.toHaveProperty('parkReason');
  });

  it('still writes the orchestrator\'s own sub-state pid', async () => {
    vi.mocked(getProcessStartTime).mockReturnValue('start-token');

    const config = await initializeWorkflow(ISSUE_NUMBER, adwId, 'orchestrator', { issueType: '/feature' });

    expect(AgentStateManager.readState(config.orchestratorStatePath)?.pid).toBe(process.pid);
  });
});

describe('initializeWorkflow: the spawn lock is taken before the run writes any state', () => {
  const adwId = `${BASE_ADW_ID}-lock`;
  const executionLogOf = (id: string) => join(AGENTS_STATE_DIR, id, 'orchestrator', 'execution.log');
  const topLevelStatePath = AgentStateManager.getTopLevelStatePath(adwId);
  const startInit = () => initializeWorkflow(ISSUE_NUMBER, adwId, 'orchestrator', { issueType: '/feature' });
  const holdsTheLock = (holderPid: number) => {
    vi.mocked(acquireIssueSpawnLock).mockReturnValue(false);
    vi.mocked(readSpawnLockRecord).mockReturnValue({ pid: holderPid, pidStartedAt: 'holder-start' });
  };
  let exit: ReturnType<typeof vi.spyOn>;

  // The trapped exit throws inside initializeWorkflow's try, so its catch also records a startup failure.
  // Production's process.exit never returns, so the assertions name the refusal line, not the log's length.
  beforeEach(() => {
    resetLogAdwId();
    mockAgent.mockResolvedValue({ ...baseAgentResult, branchName: 'feature-issue-9000-lock' });
    exit = vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new ExitSignal(code);
    });
  });

  afterEach(() => {
    exit.mockRestore();
    cleanupAdwId(adwId);
    rmSync(join(LOGS_DIR, adwId), { recursive: true, force: true });
    resetLogAdwId();
  });

  it('takes the lock under the launch boundary\'s repository before it fetches the issue', async () => {
    await startInit();

    expect(acquireIssueSpawnLock).toHaveBeenCalledWith(expect.objectContaining({ owner: 'test-owner', repo: 'test-repo' }), ISSUE_NUMBER, process.pid);
    expect(vi.mocked(acquireIssueSpawnLock).mock.invocationCallOrder[0]).toBeLessThan(mockFetchIssue.mock.invocationCallOrder[0]);
  });

  it('takes no lock when the pre-flight check fails', async () => {
    vi.mocked(accessSync).mockImplementationOnce(() => {
      throw new Error('EACCES: permission denied');
    });

    await expect(startInit()).rejects.toThrow('Pre-flight check failed');

    expect(acquireIssueSpawnLock).not.toHaveBeenCalled();
  });

  it('two launches for one issue: only the holder\'s pid, start time and stage reach the top-level state, and the loser writes nothing to it', async () => {
    vi.mocked(getProcessStartTime).mockReturnValue('holder-start');
    await startInit();
    AgentStateManager.writeTopLevelState(adwId, { workflowStage: 'build_running' });
    const holderState = readFileSync(topLevelStatePath, 'utf-8');

    holdsTheLock(process.pid);
    vi.mocked(getProcessStartTime).mockReturnValue('loser-start');
    const writeTopLevelState = vi.spyOn(AgentStateManager, 'writeTopLevelState');
    const writeState = vi.spyOn(AgentStateManager, 'writeState');
    try {
      await expect(startInit()).rejects.toThrow('process.exit(0)');

      expect(exit).toHaveBeenCalledWith(0);
      expect(writeTopLevelState).not.toHaveBeenCalled();
      expect(writeState).not.toHaveBeenCalled();
    } finally {
      writeTopLevelState.mockRestore();
      writeState.mockRestore();
    }
    expect(readFileSync(topLevelStatePath, 'utf-8')).toBe(holderState);
    const state = AgentStateManager.readTopLevelState(adwId);
    expect(state?.pid).toBe(process.pid);
    expect(state?.pidStartedAt).toBe('holder-start');
    expect(state?.workflowStage).toBe('build_running');
  });

  it('a launch that loses the lock exits 0 before it fetches the issue or touches a worktree, and says why in its execution log', async () => {
    AgentStateManager.writeTopLevelState(adwId, { adwId, issueNumber: ISSUE_NUMBER, workflowStage: 'build_running', pid: 27828, pidStartedAt: 'holder-start' });
    holdsTheLock(27828);

    await expect(startInit()).rejects.toThrow('process.exit(0)');

    expect(exit).toHaveBeenCalledWith(0);
    expect(mockFetchIssue).not.toHaveBeenCalled();
    expect(mockGitCtx.ensureWorktree).not.toHaveBeenCalled();
    expect(mockGitCtx.fetchAndResetToRemote).not.toHaveBeenCalled();
    expect(mockGitCtx.mergeLatestFromDefaultBranch).not.toHaveBeenCalled();
    expect(readFileSync(executionLogOf(adwId), 'utf-8')).toContain('Spawn lock for issue #9000 is held by pid 27828; exiting without running a phase');
  });

  it('a launch with no adwId yet that loses the lock exits 0 and has no execution log to write the refusal to', async () => {
    holdsTheLock(27828);
    const initializeState = vi.spyOn(AgentStateManager, 'initializeState');
    try {
      await expect(initializeWorkflow(ISSUE_NUMBER, null, 'orchestrator', { issueType: '/feature' })).rejects.toThrow('process.exit(0)');

      expect(exit).toHaveBeenCalledWith(0);
      expect(initializeState).not.toHaveBeenCalled();
      expect(mockFetchIssue).not.toHaveBeenCalled();
    } finally {
      initializeState.mockRestore();
    }
  });

  it('a launch that loses the lock of a phase_timeout workflow leaves resumeAttempts as it found it', async () => {
    AgentStateManager.writeTopLevelState(adwId, {
      adwId,
      issueNumber: ISSUE_NUMBER,
      workflowStage: 'phase_timeout',
      resumeAttempts: 1,
      pid: 27828,
      pidStartedAt: 'holder-start',
    });
    holdsTheLock(27828);

    await expect(startInit()).rejects.toThrow('process.exit(0)');

    const state = AgentStateManager.readTopLevelState(adwId);
    expect(state?.workflowStage).toBe('phase_timeout');
    expect(state?.resumeAttempts).toBe(1);
  });

  it('the launch that takes the lock of a phase_timeout workflow counts one resume', async () => {
    AgentStateManager.writeTopLevelState(adwId, { adwId, issueNumber: ISSUE_NUMBER, workflowStage: 'phase_timeout', resumeAttempts: 1 });

    await startInit();

    const state = AgentStateManager.readTopLevelState(adwId);
    expect(state?.resumeAttempts).toBe(2);
    expect(state?.workflowStage).toBe('starting');
  });
});

describe('initializeWorkflow: a classifier that answers Opt-Out inside a running orchestrator', () => {
  const adwId = `${BASE_ADW_ID}-opt-out`;

  afterEach(() => cleanupAdwId(adwId));

  it('an Opt-Out classification inside a running orchestrator continues as /feature and does not abort', async () => {
    mockClassify.mockResolvedValueOnce({ outcome: 'opt_out', success: true });
    mockAgent.mockResolvedValueOnce({ ...baseAgentResult, branchName: 'feature-issue-9000-opt-out' });

    const config = await initializeWorkflow(ISSUE_NUMBER, adwId, 'orchestrator');

    expect(mockClassify).toHaveBeenCalledTimes(1);
    expect(config.issueType).toBe('/feature');
  });
});
