import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../agents/regressionAuditAgent', () => ({
  runRegressionAuditAgent: vi.fn(),
}));

vi.mock('../../phases/worktreeSetup', () => ({
  copyClaudeAssetsToWorktree: vi.fn(),
}));

vi.mock('../../core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../core')>();
  return {
    ...actual,
    generateAdwId: vi.fn(() => 'abc123-regression-audit'),
    ensureLogsDirectory: vi.fn((adwId: string) => `/tmp/adw-logs/${adwId}`),
  };
});

import type { LaunchBoundary } from '../../core';
import { runRegressionAuditAgent } from '../../agents/regressionAuditAgent';
import { copyClaudeAssetsToWorktree } from '../../phases/worktreeSetup';
import { AuditRecommendation, type AuditScenarioKey } from '../../promotion/regressionAudit';
import { REGRESSION_AUDIT_CHECKOUT_BRANCH, makeRegressionAuditRunDefaults } from '../regressionAuditRunDefaults';

const WORKTREE_PATH = '/repo/.worktrees/chore-regression-audit';
const CHECKOUT = { worktreePath: WORKTREE_PATH, defaultBranch: 'trunk' };
const PLACED: AuditScenarioKey = { featurePath: 'features/regression/orders.feature', scenarioName: 'An order is placed' };

function fakeBoundary(options: { worktreeFails?: boolean; removeFails?: boolean } = {}) {
  const calls: string[] = [];
  const gitContext = {
    selfHost: false,
    owner: 'acme',
    repo: 'widgets',
    removeWorktree: vi.fn((branch: string) => {
      calls.push(`removeWorktree ${branch}`);
      if (options.removeFails) throw new Error('no such worktree');
    }),
    createWorktreeForNewBranch: vi.fn((branch: string, base: string) => {
      calls.push(`createWorktreeForNewBranch ${branch} ${base}`);
      if (options.worktreeFails) throw new Error('git worktree add failed');
      return WORKTREE_PATH;
    }),
  };
  const codeHost = { getDefaultBranch: vi.fn(() => 'trunk') };
  const boundary = { gitContext, providers: { codeHost, issueTracker: {} } } as unknown as LaunchBoundary;
  return { boundary, gitContext, calls };
}

describe('makeRegressionAuditRunDefaults', () => {
  beforeEach(() => {
    vi.mocked(runRegressionAuditAgent).mockReset();
    vi.mocked(copyClaudeAssetsToWorktree).mockReset();
  });

  describe('prepareCheckout', () => {
    it('removes a stale chore/regression-audit worktree and creates it from the default branch', () => {
      const { boundary, gitContext, calls } = fakeBoundary({ removeFails: true });

      const checkout = makeRegressionAuditRunDefaults(boundary, vi.fn()).prepareCheckout();

      expect(REGRESSION_AUDIT_CHECKOUT_BRANCH).toBe('chore/regression-audit');
      expect(checkout).toEqual(CHECKOUT);
      expect(calls).toEqual(['removeWorktree chore/regression-audit', 'createWorktreeForNewBranch chore/regression-audit trunk']);
      expect(copyClaudeAssetsToWorktree).toHaveBeenCalledWith(WORKTREE_PATH, gitContext);
    });

    it('returns null and warns when the checkout cannot be made', () => {
      const { boundary } = fakeBoundary({ worktreeFails: true });
      const log = vi.fn();

      expect(makeRegressionAuditRunDefaults(boundary, log).prepareCheckout()).toBeNull();
      expect(log).toHaveBeenCalledWith(expect.stringContaining('regressionAudit: could not check out the default branch'), 'warn');
    });
  });

  describe('analyse', () => {
    it('runs the agent in the checkout with no subprocess environment and a per-batch output file', async () => {
      const audits = [{ ...PLACED, boundary: 'cli', coveringUnitTest: null, recommendation: AuditRecommendation.Keep, reason: 'r' }];
      vi.mocked(runRegressionAuditAgent).mockResolvedValue({ success: true, output: '[]', totalCostUsd: 0.5, audits });
      const { boundary, gitContext } = fakeBoundary();
      const log = vi.fn();
      const defaults = makeRegressionAuditRunDefaults(boundary, log);

      await expect(defaults.analyse([PLACED], CHECKOUT, 3)).resolves.toEqual(audits);
      await defaults.analyse([PLACED], CHECKOUT, 4);

      const [batch, options] = vi.mocked(runRegressionAuditAgent).mock.calls[0];
      expect(batch).toEqual([PLACED]);
      expect(options).toEqual({
        logsDir: '/tmp/adw-logs/abc123-regression-audit',
        cwd: WORKTREE_PATH,
        outputFileName: 'regression-audit-agent-3.jsonl',
        phaseName: 'regressionAudit',
        launchContext: { selfHost: false, adwId: 'abc123-regression-audit', gitContext },
      });
      expect(options).not.toHaveProperty('subprocessEnv');
      expect(vi.mocked(runRegressionAuditAgent).mock.calls[1][1]).toMatchObject({ logsDir: '/tmp/adw-logs/abc123-regression-audit', outputFileName: 'regression-audit-agent-4.jsonl' });
      expect(log).toHaveBeenCalledWith('regressionAudit: the audit of batch 3 cost $0.5000', 'info');
    });

    it('throws when the agent fails', async () => {
      vi.mocked(runRegressionAuditAgent).mockResolvedValue({ success: false, output: 'invalid answer', audits: [] });
      const { boundary } = fakeBoundary();

      await expect(makeRegressionAuditRunDefaults(boundary, vi.fn()).analyse([PLACED], CHECKOUT, 1)).rejects.toThrow('the audit of batch 1 failed: invalid answer');
    });
  });

  describe('cleanupCheckout', () => {
    it('never throws', () => {
      const { boundary, calls } = fakeBoundary({ removeFails: true });
      const log = vi.fn();

      expect(() => makeRegressionAuditRunDefaults(boundary, log).cleanupCheckout(CHECKOUT)).not.toThrow();
      expect(calls).toEqual(['removeWorktree chore/regression-audit']);
      expect(log).toHaveBeenCalledWith(expect.stringContaining('regressionAudit: could not remove the checkout of chore/regression-audit'), 'warn');
    });
  });
});
