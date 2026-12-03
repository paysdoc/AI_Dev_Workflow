import { describe, it, expect, vi } from 'vitest';
import type { LaunchBoundary } from '../../core';
import type { DecisionProposalRef, ProposalCloseReason } from '../../promotion/promotionDecider';
import type { ImplementationIssueRef } from '../../promotion/promotionImplementationIssue';
import type { ProposalIssueSpec } from '../../promotion/proposalBody';
import { buildAuditDecisionComment, readDecisionRecord } from '../../promotion/proposalDecisionRecord';
import { AUDIT_SCENARIO_KEYING, AuditRecommendation, buildRegressionAudit, type AuditScenarioKey } from '../../promotion/regressionAudit';
import { buildAuditRemovalIssue } from '../../promotion/regressionAuditRemoval';
import { runRegressionAuditDecisionPass, type RegressionAuditDecisionPassDeps } from '../regressionAuditDecisionPass';

const NOW = new Date('2026-11-28T12:00:00Z');
const DAY_MS = 86_400_000;
const FIRST_FILED = 1600;
const PLACED: AuditScenarioKey = { featurePath: 'features/regression/orders.feature', scenarioName: 'An order is placed' };
const CANCELLED: AuditScenarioKey = { featurePath: 'features/regression/orders.feature', scenarioName: 'An order is cancelled' };
const COMPUTED: AuditScenarioKey = { featurePath: 'features/regression/invoices.feature', scenarioName: 'An invoice total is computed' };
const SUITE = [PLACED, CANCELLED, COMPUTED];

interface AuditFixture {
  readonly number?: number;
  readonly state?: string;
  readonly closeReason?: ProposalCloseReason;
  readonly kept?: readonly AuditScenarioKey[];
  readonly ageDays?: number;
  readonly comments?: readonly string[];
}

function audit({ number = 1500, state = 'CLOSED', closeReason = 'completed', kept = [PLACED], ageDays = 3, comments = [] }: AuditFixture = {}): DecisionProposalRef {
  const audits = SUITE.map((key) => ({ ...key, boundary: null, coveringUnitTest: null, reason: 'r', recommendation: kept.some((k) => AUDIT_SCENARIO_KEYING.isSame(k, key)) ? AuditRecommendation.Keep : AuditRecommendation.Remove }));
  const createdAt = new Date(NOW.getTime() - ageDays * DAY_MS).toISOString();
  return { number, state, closeReason, body: buildRegressionAudit(audits, NOW).pages[0], createdAt, comments };
}

/** A forge in memory: what the pass files and records is kept, in the order it happened. */
function passDeps(audits: readonly DecisionProposalRef[], removalIssues: readonly ImplementationIssueRef[] = [], overrides: Partial<Omit<RegressionAuditDecisionPassDeps, 'boundary'>> = {}) {
  const issues = [...removalIssues];
  const filed: ProposalIssueSpec[] = [];
  const records: { readonly auditNumber: number; readonly comment: string }[] = [];
  const events: string[] = [];
  const log = vi.fn();
  const deps = {
    boundary: {} as LaunchBoundary,
    log,
    listAudits: vi.fn((): readonly DecisionProposalRef[] => audits),
    listRemovalIssues: vi.fn((): readonly ImplementationIssueRef[] => issues),
    fileRemovalIssue: vi.fn(async (spec: ProposalIssueSpec): Promise<number> => {
      const number = FIRST_FILED + filed.length;
      filed.push(spec);
      issues.push({ number, body: spec.body, state: 'OPEN' });
      events.push(`file #${number}`);
      return number;
    }),
    recordDecision: vi.fn((auditNumber: number, comment: string): boolean => {
      records.push({ auditNumber, comment });
      events.push(`record #${auditNumber}`);
      return true;
    }),
    lockPass: vi.fn(async (): Promise<boolean> => true),
    unlockPass: vi.fn(),
    ...overrides,
  };
  return { deps, filed, records, events, log };
}

function loggedLines(log: ReturnType<typeof vi.fn>): string[] {
  return log.mock.calls.map((call: unknown[]) => String(call[0]));
}

describe('runRegressionAuditDecisionPass', () => {
  it('files one removal issue for an audit closed as completed with scenarios unticked, then records the decision', async () => {
    const { deps, filed, records, events, log } = passDeps([audit({ kept: [PLACED] })]);

    const outcome = await runRegressionAuditDecisionPass(deps);

    expect(filed).toEqual([buildAuditRemovalIssue({ auditNumber: 1500, removed: [CANCELLED, COMPUTED] })]);
    expect(events).toEqual(['file #1600', 'record #1500']);
    expect(records[0].comment).toBe(buildAuditDecisionComment({ kind: 'removal_filed', removalIssue: 1600, kept: [PLACED], removed: [CANCELLED, COMPUTED] }));
    expect(outcome).toEqual({ kind: 'acted', outcomes: [{ kind: 'removal_filed', audit: 1500, removalIssue: 1600, kept: [PLACED], removed: [CANCELLED, COMPUTED] }] });
    expect(loggedLines(log)).toContain('regressionAuditDecisionPass: filed audit removal issue #1600 for Regression Suite audit #1500 with 2 scenario(s)');
  });

  it('files nothing and records keep-all for an audit closed as completed with every scenario ticked', async () => {
    const { deps, filed, records } = passDeps([audit({ kept: SUITE })]);

    expect(await runRegressionAuditDecisionPass(deps)).toEqual({ kind: 'acted', outcomes: [{ kind: 'unchanged', audit: 1500, reason: 'nothing_unticked' }] });
    expect(filed).toEqual([]);
    expect(records.map(({ comment }) => readDecisionRecord([comment]))).toEqual(['approved']);
    expect(records[0].comment).toContain('ADW keeps all 3 and filed nothing');
  });

  it('files nothing and records declined for an audit closed as not planned', async () => {
    const { deps, filed, records, log } = passDeps([audit({ closeReason: 'not_planned', kept: [] })]);

    expect(await runRegressionAuditDecisionPass(deps)).toEqual({ kind: 'acted', outcomes: [{ kind: 'unchanged', audit: 1500, reason: 'not_planned' }] });
    expect(filed).toEqual([]);
    expect(records.map(({ comment }) => readDecisionRecord([comment]))).toEqual(['declined']);
    expect(loggedLines(log)).toContain('regressionAuditDecisionPass: Regression Suite audit #1500 was closed as not planned — changed nothing');
  });

  it('does nothing at all for an open audit of any age (no comment, no close, no issue)', async () => {
    for (const ageDays of [1, 31, 400]) {
      const { deps, events } = passDeps([audit({ state: 'OPEN', kept: [], ageDays })]);
      expect(await runRegressionAuditDecisionPass(deps)).toEqual({ kind: 'skipped', reason: 'nothing_to_decide' });
      expect(events).toEqual([]);
    }
  });

  it('does nothing for an audit closed for an unread reason', async () => {
    const { deps, events } = passDeps([audit({ closeReason: 'unread', kept: [], ageDays: 400 })]);

    expect(await runRegressionAuditDecisionPass(deps)).toEqual({ kind: 'skipped', reason: 'nothing_to_decide' });
    expect(events).toEqual([]);
  });

  it('reuses a removal issue already filed for that audit (retry after a crash) and records', async () => {
    const alreadyFiled = { number: 1550, body: buildAuditRemovalIssue({ auditNumber: 1500, removed: [CANCELLED, COMPUTED] }).body, state: 'OPEN' };
    const { deps, filed, events } = passDeps([audit()], [alreadyFiled]);

    const outcome = await runRegressionAuditDecisionPass(deps);

    expect(filed).toEqual([]);
    expect(events).toEqual(['record #1500']);
    expect(outcome).toMatchObject({ kind: 'acted', outcomes: [{ kind: 'removal_filed', audit: 1500, removalIssue: 1550 }] });
  });

  it('acts on a recorded audit never again, across restarts', async () => {
    const first = passDeps([audit()]);
    await runRegressionAuditDecisionPass(first.deps);
    const recorded = audit({ comments: first.records.map(({ comment }) => comment) });

    const restarted = passDeps([recorded], [{ number: FIRST_FILED, body: first.filed[0].body, state: 'OPEN' }]);

    expect(await runRegressionAuditDecisionPass(restarted.deps)).toEqual({ kind: 'skipped', reason: 'nothing_to_decide' });
    expect(restarted.events).toEqual([]);
  });

  it('skips when the audits cannot be listed', async () => {
    const { deps, log } = passDeps([], [], { listAudits: vi.fn(() => { throw new Error('forge down'); }) });

    expect(await runRegressionAuditDecisionPass(deps)).toEqual({ kind: 'skipped', reason: 'listing_failed' });
    expect(log).toHaveBeenCalledWith(expect.stringContaining('regressionAuditDecisionPass: could not list the Regression Suite audits'), 'warn');
  });

  it('skips with nothing_to_decide', async () => {
    const { deps, log } = passDeps([]);

    expect(await runRegressionAuditDecisionPass(deps)).toEqual({ kind: 'skipped', reason: 'nothing_to_decide' });
    expect(loggedLines(log)).toContain('regressionAuditDecisionPass: no Regression Suite audit awaits a decision');
  });

  it('reports a failed audit without a record and still acts on the next one', async () => {
    const fileRemovalIssue = vi.fn(async (spec: ProposalIssueSpec): Promise<number> => {
      if (spec.title.endsWith('#1500')) throw new Error('label refused');
      return 1700;
    });
    const recordDecision = vi.fn((auditNumber: number): boolean => auditNumber !== 1502);
    const audits = [audit({ number: 1502, closeReason: 'not_planned' }), audit({ number: 1501 }), audit({ number: 1500 })];
    const { deps } = passDeps(audits, [], { fileRemovalIssue, recordDecision });

    const outcome = await runRegressionAuditDecisionPass(deps);

    expect(outcome).toMatchObject({
      kind: 'acted',
      outcomes: [{ kind: 'failed', audit: 1500 }, { kind: 'removal_filed', audit: 1501, removalIssue: 1700 }, { kind: 'failed', audit: 1502 }],
    });
    expect(recordDecision.mock.calls.map(([auditNumber]) => auditNumber)).toEqual([1501, 1502]);
  });

  it('never closes an audit', async () => {
    const { deps, events } = passDeps([audit(), audit({ number: 1501, closeReason: 'not_planned' }), audit({ number: 1502, kept: SUITE }), audit({ number: 1503, state: 'OPEN', ageDays: 90 })]);

    await runRegressionAuditDecisionPass(deps);

    expect(events.filter((event) => event.startsWith('close'))).toEqual([]);
    expect(Object.keys(deps)).not.toContain('closeAudit');
  });

  it('never throws', async () => {
    const throwing = (): never => {
      throw new Error('boom');
    };
    const breakages: Partial<Omit<RegressionAuditDecisionPassDeps, 'boundary'>>[] = [
      { listRemovalIssues: vi.fn(throwing) },
      { recordDecision: vi.fn(throwing) },
      { fileRemovalIssue: vi.fn(throwing) },
    ];
    for (const overrides of breakages) {
      const { deps } = passDeps([audit()], [], overrides);
      await expect(runRegressionAuditDecisionPass(deps)).resolves.toMatchObject({ kind: 'acted', outcomes: [{ kind: 'failed', audit: 1500 }] });
    }
  });
});
