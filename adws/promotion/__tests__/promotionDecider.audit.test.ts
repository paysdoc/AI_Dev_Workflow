import { describe, expect, it } from 'vitest';
import {
  AuditUnchangedReason,
  ProposalState,
  auditActions,
  decideAudit,
  decidePromotion,
  openAuditOf,
  type DecisionProposalRef,
  type ProposalCloseReason,
} from '../promotionDecider.ts';
import { buildDecisionComment } from '../proposalDecisionRecord.ts';
import { AUDIT_SCENARIO_KEYING, AuditRecommendation, MAX_AUDIT_REASON_LENGTH, buildRegressionAudit, readAuditScenarios, type AuditScenarioKey } from '../regressionAudit.ts';

const NOW = new Date('2026-11-28T12:00:00Z');
const DAY_MS = 86_400_000;

const PLACED: AuditScenarioKey = { featurePath: 'features/regression/orders.feature', scenarioName: 'An order is placed' };
const CANCELLED: AuditScenarioKey = { featurePath: 'features/regression/orders.feature', scenarioName: 'An order is cancelled' };
const COMPUTED: AuditScenarioKey = { featurePath: 'features/regression/invoices.feature', scenarioName: 'An invoice total is computed' };
const SUITE = [PLACED, CANCELLED, COMPUTED];

function daysAgo(days: number): string {
  return new Date(NOW.getTime() - days * DAY_MS).toISOString();
}

function reading(key: AuditScenarioKey, ticked: boolean) {
  return { ...key, ticked };
}

function isAmong(key: AuditScenarioKey, keys: readonly AuditScenarioKey[]): boolean {
  return keys.some((known) => AUDIT_SCENARIO_KEYING.isSame(known, key));
}

/** The audit as filed for SUITE, with exactly the `kept` scenarios ticked. */
function auditBody(kept: readonly AuditScenarioKey[]): string {
  const audits = SUITE.map((key) => ({ ...key, boundary: null, coveringUnitTest: null, reason: 'r', recommendation: isAmong(key, kept) ? AuditRecommendation.Keep : AuditRecommendation.Remove }));
  return buildRegressionAudit(audits, NOW).pages[0];
}

interface AuditFixture {
  readonly number?: number;
  readonly state?: string;
  readonly closeReason?: ProposalCloseReason;
  readonly kept?: readonly AuditScenarioKey[];
  readonly ageDays?: number;
  readonly comments?: readonly string[];
  readonly body?: string;
}

function audit({ number = 1500, state = 'CLOSED', closeReason = 'completed', kept = [PLACED], ageDays = 3, comments = [], body }: AuditFixture = {}): DecisionProposalRef {
  return { number, state, closeReason, body: body ?? auditBody(kept), createdAt: daysAgo(ageDays), comments };
}

const EXTRA: AuditScenarioKey = { featurePath: 'features/regression/extra.feature', scenarioName: 'Extra' };
const PAGED_SUITE: readonly AuditScenarioKey[] = Array.from({ length: 100 }, (_, index) => ({ featurePath: `features/regression/paged-${index}.feature`, scenarioName: `Paged scenario ${index}` }));
/** As ADW files a suite one description cannot hold: the description, then its page comments; every scenario recommended to keep. */
const PAGED = buildRegressionAudit(
  PAGED_SUITE.map((key) => ({ ...key, boundary: null, coveringUnitTest: null, reason: 'r'.repeat(MAX_AUDIT_REASON_LENGTH), recommendation: AuditRecommendation.Keep })),
  NOW,
).pages;
/** The first scenario of ADW's page 2, which the owner unticks: pages are packed in inventory order. */
const UNTICKED_ON_PAGE_2 = PAGED_SUITE[readAuditScenarios(PAGED[0], []).length];
const PAGED_DECISION = { kind: 'remove', kept: PAGED_SUITE.filter((key) => !AUDIT_SCENARIO_KEYING.isSame(key, UNTICKED_ON_PAGE_2)), removed: [UNTICKED_ON_PAGE_2] };

/** The paged audit closed as completed with UNTICKED_ON_PAGE_2 unticked on ADW's page 2, and `later` posted after ADW's pages. */
function pagedAudit(later: readonly string[] = []): DecisionProposalRef {
  return audit({ body: PAGED[0], comments: [PAGED[1].replace('- [x]', '- [ ]'), ...PAGED.slice(2), ...later] });
}

/** Someone's comment with a page marker: a box that would add a removal, and a ticked one that would keep `kept`. */
function forgedPage(page: number, kept: AuditScenarioKey): string {
  return [`<!-- adw-audit-page:${page} -->`, `- [ ] ${AUDIT_SCENARIO_KEYING.markerOf(EXTRA)}`, `- [x] ${AUDIT_SCENARIO_KEYING.markerOf(kept)}`].join('\n');
}

describe('decideAudit', () => {
  it('closed as completed with some unticked removes the unticked and keeps the ticked', () => {
    const decision = decideAudit({ state: ProposalState.ClosedAsCompleted, scenarios: [reading(PLACED, true), reading(CANCELLED, false), reading(COMPUTED, false)] });
    expect(decision).toEqual({ kind: 'remove', kept: [PLACED], removed: [CANCELLED, COMPUTED] });
  });

  it('closed as completed with nothing ticked removes every scenario', () => {
    const decision = decideAudit({ state: ProposalState.ClosedAsCompleted, scenarios: SUITE.map((key) => reading(key, false)) });
    expect(decision).toEqual({ kind: 'remove', kept: [], removed: SUITE });
  });

  it('closed as completed with every scenario ticked changes nothing (nothing_unticked)', () => {
    const decision = decideAudit({ state: ProposalState.ClosedAsCompleted, scenarios: SUITE.map((key) => reading(key, true)) });
    expect(decision).toEqual({ kind: 'unchanged', reason: AuditUnchangedReason.NothingUnticked, kept: SUITE });
  });

  it('closed as completed with no readable scenario changes nothing', () => {
    expect(decideAudit({ state: ProposalState.ClosedAsCompleted, scenarios: [] })).toEqual({ kind: 'unchanged', reason: AuditUnchangedReason.NothingUnticked, kept: [] });
  });

  it('closed as not planned changes nothing whatever is ticked', () => {
    for (const ticked of [true, false]) {
      const decision = decideAudit({ state: ProposalState.ClosedAsNotPlanned, scenarios: SUITE.map((key) => reading(key, ticked)) });
      expect(decision).toEqual({ kind: 'unchanged', reason: AuditUnchangedReason.NotPlanned, kept: SUITE });
    }
  });

  it('open waits', () => {
    expect(decideAudit({ state: ProposalState.Open, scenarios: SUITE.map((key) => reading(key, false)) })).toEqual({ kind: 'wait' });
  });

  it('closed for an unread reason waits', () => {
    expect(decideAudit({ state: ProposalState.ClosedForUnreadReason, scenarios: SUITE.map((key) => reading(key, false)) })).toEqual({ kind: 'wait' });
  });

  it('returns keys without ticked', () => {
    const decision = decideAudit({ state: ProposalState.ClosedAsCompleted, scenarios: [reading(PLACED, true), reading(COMPUTED, false)] });
    const keys = decision.kind === 'remove' ? [...decision.kept, ...decision.removed] : [];
    expect(keys).toHaveLength(2);
    for (const key of keys) expect(Object.keys(key).sort()).toEqual(['featurePath', 'scenarioName']);
  });
});

describe('auditActions', () => {
  it('an audit open for 31 days, and one open for 400 days, yields no action (never expires)', () => {
    expect(auditActions([audit({ number: 1, state: 'OPEN', ageDays: 31, kept: [] }), audit({ number: 2, state: 'OPEN', ageDays: 400 }), { ...audit({ number: 3, ageDays: 400 }), state: undefined }])).toEqual([]);
  });

  it('a closed-as-unread audit 400 days old yields no action', () => {
    expect(auditActions([audit({ closeReason: 'unread', ageDays: 400, kept: [] })])).toEqual([]);
  });

  it('orders actions by ascending audit number', () => {
    const later = audit({ number: 1600, closeReason: 'not_planned' });
    const earlier = audit({ number: 1500 });
    expect(auditActions([later, earlier]).map((action) => [action.audit.number, action.decision.kind])).toEqual([
      [1500, 'remove'],
      [1600, 'unchanged'],
    ]);
  });

  it('an audit with any decision record yields nothing, also when it was reopened or closed again', () => {
    const record = buildDecisionComment({ outcome: 'approved', approved: [], declined: [], missing: [], implementationIssue: null });
    const recorded = [audit({ comments: [record] }), audit({ number: 1501, state: 'OPEN', comments: ['thanks', record] }), audit({ number: 1502, closeReason: 'not_planned', comments: [record] })];
    expect(auditActions(recorded)).toEqual([]);
  });

  it('reads the ticks of page comments', () => {
    expect(PAGED.length).toBeGreaterThan(1);
    expect(auditActions([pagedAudit()])[0].decision).toEqual(PAGED_DECISION);
  });

  it('a page-marker comment someone else posts on a one-page audit adds no removal and no keep', () => {
    expect(auditActions([audit({ kept: [PLACED], comments: [forgedPage(2, CANCELLED)] })])[0].decision).toEqual({ kind: 'remove', kept: [PLACED], removed: [CANCELLED, COMPUTED] });
  });

  it('a later duplicate of a page adds no removal and no keep', () => {
    expect(auditActions([pagedAudit([forgedPage(2, UNTICKED_ON_PAGE_2)])])[0].decision).toEqual(PAGED_DECISION);
  });

  it('a page number above the page count the description states, or page 1, adds no removal and no keep', () => {
    for (const page of [PAGED.length + 1, 1]) expect(auditActions([pagedAudit([forgedPage(page, UNTICKED_ON_PAGE_2)])])[0].decision).toEqual(PAGED_DECISION);
  });

  it('ignores an audit closed as completed whose only unticked line is in a comment without a page marker', () => {
    const copied = `- [ ] ${AUDIT_SCENARIO_KEYING.markerOf({ featurePath: 'features/regression/extra.feature', scenarioName: 'Extra' })}`;
    const [action] = auditActions([audit({ kept: SUITE, comments: [copied] })]);
    expect(action.decision).toEqual({ kind: 'unchanged', reason: AuditUnchangedReason.NothingUnticked, kept: SUITE });
  });
});

describe('openAuditOf', () => {
  it('returns the lowest open audit', () => {
    expect(openAuditOf([audit({ number: 9, state: 'OPEN' }), audit({ number: 4, state: 'open' }), audit({ number: 2 })])).toBe(4);
  });

  it('returns null when every audit is closed', () => {
    expect(openAuditOf([audit({ number: 9 }), audit({ number: 4, closeReason: 'not_planned' })])).toBeNull();
    expect(openAuditOf([])).toBeNull();
  });

  it('treats an absent state as open', () => {
    expect(openAuditOf([{ number: 7, body: '' }])).toBe(7);
  });
});

describe('promotion rules unchanged', () => {
  it('decidePromotion still declines an open proposal at 30 days', () => {
    const decision = decidePromotion({ state: ProposalState.Open, candidates: [], createdAt: new Date(NOW.getTime() - 30 * DAY_MS), now: NOW });
    expect(decision).toEqual({ kind: 'decline', reason: 'expired', declined: [] });
  });
});
