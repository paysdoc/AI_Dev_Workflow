import { describe, it, expect, vi } from 'vitest';
import type { LaunchBoundary } from '../../core';
import type { FeatureFileSource } from '../../proof/featureScenarioIndex';
import { AuditRecommendation, readAuditScenarios, type AuditScenarioKey, type RegressionAuditSpec, type ScenarioAudit } from '../../promotion/regressionAudit';
import type { ProposalIssueRef } from '../../promotion/proposalPassDecision';
import type { ProposalCheckout } from '../promotionProposalDefaults';
import { MAX_AUDIT_BATCH_SCENARIOS, runRegressionAudit, type RegressionAuditRunDeps } from '../regressionAuditRun';

const NOW = new Date('2026-11-28T12:00:00Z');
const AUDIT = 1480;
const CHECKOUT: ProposalCheckout = { worktreePath: '/repo/.worktrees/chore-regression-audit', defaultBranch: 'trunk' };

function featureFile(path: string, names: readonly string[]): FeatureFileSource {
  return { path, content: ['@regression', 'Feature: f', ...names.flatMap((name) => ['', `  Scenario: ${name}`, '    Given a step'])].join('\n') };
}

/** `count` scenarios spread over files of ten, each name `pad` characters longer than its stem. */
function suite(count: number, pad = 0): FeatureFileSource[] {
  const names = Array.from({ length: count }, (_, index) => `Scenario ${String(index).padStart(3, '0')}${' x'.repeat(pad / 2)}`);
  return Array.from({ length: Math.ceil(count / 10) }, (_, file) => featureFile(`features/regression/file-${String(file).padStart(2, '0')}.feature`, names.slice(file * 10, file * 10 + 10)));
}

function auditOf(key: AuditScenarioKey, reason = 'It drives the cli.'): ScenarioAudit {
  return { ...key, boundary: 'cli', coveringUnitTest: null, recommendation: AuditRecommendation.Keep, reason };
}

function runDeps(features: readonly FeatureFileSource[], overrides: Partial<Omit<RegressionAuditRunDeps, 'boundary'>> = {}) {
  const filed: RegressionAuditSpec[] = [];
  const batches: { readonly batch: readonly AuditScenarioKey[]; readonly batchNumber: number }[] = [];
  const comments: string[] = [];
  const events: string[] = [];
  const log = vi.fn();
  const deps = {
    boundary: {} as LaunchBoundary,
    now: NOW,
    log,
    listAudits: vi.fn((): readonly ProposalIssueRef[] => [{ number: 1400, body: '', state: 'CLOSED' }]),
    prepareCheckout: vi.fn((): ProposalCheckout | null => CHECKOUT),
    readRegressionFeatures: vi.fn((): readonly FeatureFileSource[] => features),
    analyse: vi.fn(async (batch: readonly AuditScenarioKey[], _checkout: ProposalCheckout, batchNumber: number): Promise<readonly ScenarioAudit[]> => {
      batches.push({ batch, batchNumber });
      return batch.map((key) => auditOf(key, 'r'.repeat(700)));
    }),
    fileAudit: vi.fn(async (spec: RegressionAuditSpec): Promise<number> => {
      filed.push(spec);
      events.push('file');
      return AUDIT;
    }),
    postComment: vi.fn((issueNumber: number, text: string): void => {
      comments.push(text);
      events.push(`comment #${issueNumber}`);
    }),
    readComments: vi.fn((): readonly string[] => comments),
    cleanupCheckout: vi.fn((): void => {
      events.push('cleanup');
    }),
    ...overrides,
  };
  return { deps, filed, batches, comments, events, log };
}

function loggedLines(log: ReturnType<typeof vi.fn>): string[] {
  return log.mock.calls.map((call: unknown[]) => String(call[0]));
}

describe('runRegressionAudit', () => {
  it('files one audit for the suite with every scenario, in batches of MAX_AUDIT_BATCH_SCENARIOS in inventory order', async () => {
    const { deps, filed, batches } = runDeps(suite(32));

    await runRegressionAudit(deps);

    expect(MAX_AUDIT_BATCH_SCENARIOS).toBe(15);
    expect(batches.map(({ batch, batchNumber }) => [batchNumber, batch.length])).toEqual([[1, 15], [2, 15], [3, 2]]);
    const inventory = batches.flatMap(({ batch }) => batch.map((key) => key.scenarioName));
    expect(inventory).toEqual(Array.from({ length: 32 }, (_, index) => `Scenario ${String(index).padStart(3, '0')}`));
    expect(filed).toHaveLength(1);
    expect(readAuditScenarios(filed[0].pages[0], filed[0].pages.slice(1)).map((key) => key.scenarioName)).toEqual(inventory);
    expect(filed[0].labels).toEqual(['adw:none', 'regression-audit']);
    expect(deps.analyse).toHaveBeenCalledWith(expect.anything(), CHECKOUT, 1);
  });

  it('posts pages 2..p as comments in order and returns filed with issue, scenarios and pages', async () => {
    const { deps, filed, comments, log } = runDeps(suite(120, 120));

    const outcome = await runRegressionAudit(deps);

    const { pages } = filed[0];
    expect(pages.length).toBeGreaterThan(2);
    expect(comments).toEqual(pages.slice(1));
    expect(deps.postComment).toHaveBeenCalledWith(AUDIT, pages[1]);
    expect(outcome).toEqual({ kind: 'filed', issueNumber: AUDIT, scenarios: 120, pages: pages.length });
    expect(loggedLines(log)).toContain(`regressionAudit: filed Regression Suite audit #${AUDIT} with 120 scenario(s) on ${pages.length} page(s)`);
  });

  it('refuses while an audit is open: no checkout, no agent, nothing filed', async () => {
    const { deps, log } = runDeps(suite(3), { listAudits: vi.fn(() => [{ number: 1401, body: '', state: 'CLOSED' }, { number: 1402, body: '', state: 'OPEN' }]) });

    expect(await runRegressionAudit(deps)).toMatchObject({ kind: 'refused', reason: 'audit_open' });
    expect(deps.prepareCheckout).not.toHaveBeenCalled();
    expect(deps.analyse).not.toHaveBeenCalled();
    expect(deps.fileAudit).not.toHaveBeenCalled();
    expect(loggedLines(log)).toContain('regressionAudit: Regression Suite audit #1402 is still open — not filing another');
  });

  it('refuses when the audits cannot be listed', async () => {
    const { deps } = runDeps(suite(3), { listAudits: vi.fn(() => { throw new Error('forge down'); }) });

    expect(await runRegressionAudit(deps)).toMatchObject({ kind: 'refused', reason: 'listing_failed' });
    expect(deps.prepareCheckout).not.toHaveBeenCalled();
  });

  it('refuses when no checkout can be made', async () => {
    const { deps } = runDeps(suite(3), { prepareCheckout: vi.fn(() => null) });

    expect(await runRegressionAudit(deps)).toMatchObject({ kind: 'refused', reason: 'no_checkout' });
    expect(deps.analyse).not.toHaveBeenCalled();
    expect(deps.cleanupCheckout).not.toHaveBeenCalled();
  });

  it('refuses an empty Regression Suite without starting the agent', async () => {
    const { deps } = runDeps([featureFile('features/regression/empty.feature', [])]);

    expect(await runRegressionAudit(deps)).toMatchObject({ kind: 'refused', reason: 'no_scenarios' });
    expect(deps.analyse).not.toHaveBeenCalled();
    expect(deps.fileAudit).not.toHaveBeenCalled();
  });

  it('refuses when a regression feature file cannot be parsed, naming it', async () => {
    const broken = { path: 'features/regression/broken.feature', content: 'not Gherkin at all\nFeature: f\n' };
    const { deps, log } = runDeps([...suite(3), broken]);

    const outcome = await runRegressionAudit(deps);

    expect(outcome).toMatchObject({ kind: 'refused', reason: 'unreadable_feature' });
    expect(outcome.kind === 'refused' ? outcome.detail : '').toContain('features/regression/broken.feature');
    expect(deps.analyse).not.toHaveBeenCalled();
    expect(loggedLines(log).some((line) => line.includes('features/regression/broken.feature'))).toBe(true);
  });

  it("fails and files nothing when any batch's agent fails", async () => {
    const analyse = vi.fn(async (batch: readonly AuditScenarioKey[], _checkout: ProposalCheckout, batchNumber: number): Promise<readonly ScenarioAudit[]> => {
      if (batchNumber === 2) throw new Error('the audit of batch 2 failed');
      return batch.map((key) => auditOf(key));
    });
    const { deps } = runDeps(suite(20), { analyse });

    expect(await runRegressionAudit(deps)).toMatchObject({ kind: 'failed', reason: 'error' });
    expect(deps.fileAudit).not.toHaveBeenCalled();
  });

  it('fails when filing throws', async () => {
    const { deps } = runDeps(suite(3), { fileAudit: vi.fn(async () => { throw new Error('label refused'); }) });

    const outcome = await runRegressionAudit(deps);

    expect(outcome).toMatchObject({ kind: 'failed', reason: 'error' });
    expect(outcome.kind === 'failed' && outcome.reason === 'error' ? outcome.detail : '').toContain('label refused');
  });

  it('fails as incomplete naming the pages that were not read back, keeping the issue', async () => {
    const posted: string[] = [];
    const postComment = vi.fn((_issueNumber: number, text: string) => {
      if (!text.includes('<!-- adw-audit-page:3 -->')) posted.push(text);
    });
    const { deps, log } = runDeps(suite(120, 120), { postComment, readComments: vi.fn(() => posted) });

    expect(await runRegressionAudit(deps)).toEqual({ kind: 'failed', reason: 'incomplete', issueNumber: AUDIT, missingPages: [3] });
    expect(loggedLines(log).some((line) => line.includes(`#${AUDIT}`) && line.includes('close it as not planned and run the command again'))).toBe(true);
  });

  it('removes the checkout on every exit after it was made', async () => {
    const exits: Partial<Omit<RegressionAuditRunDeps, 'boundary'>>[] = [
      {},
      { readRegressionFeatures: vi.fn(() => []) },
      { readRegressionFeatures: vi.fn(() => [{ path: 'features/regression/broken.feature', content: 'not Gherkin\nFeature: f\n' }]) },
      { analyse: vi.fn(async () => { throw new Error('agent failed'); }) },
      { fileAudit: vi.fn(async () => { throw new Error('filing failed'); }) },
      { readComments: vi.fn(() => { throw new Error('read failed'); }) },
    ];
    for (const overrides of exits) {
      const { deps } = runDeps(suite(120, 120), overrides);
      await runRegressionAudit(deps);
      expect(deps.cleanupCheckout).toHaveBeenCalledTimes(1);
      expect(deps.cleanupCheckout).toHaveBeenCalledWith(CHECKOUT);
    }
  });

  it('never throws', async () => {
    const throwing = (): never => {
      throw new Error('boom');
    };
    const breakages: Partial<Omit<RegressionAuditRunDeps, 'boundary'>>[] = [
      { prepareCheckout: vi.fn(throwing) },
      { readRegressionFeatures: vi.fn(throwing) },
      { postComment: vi.fn(throwing) },
      { cleanupCheckout: vi.fn(throwing) },
    ];
    for (const overrides of breakages) {
      const { deps } = runDeps(suite(120, 120), overrides);
      await expect(runRegressionAudit(deps)).resolves.toMatchObject({ kind: 'failed' });
    }
  });
});
