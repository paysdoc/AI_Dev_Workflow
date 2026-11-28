import { describe, expect, it } from 'vitest';
import { AuditUnchangedReason } from '../promotionDecider.ts';
import { buildAuditDecisionComment, hasDecisionRecord, readDecisionRecord } from '../proposalDecisionRecord.ts';
import type { AuditScenarioKey } from '../regressionAudit.ts';

const PLACED: AuditScenarioKey = { featurePath: 'features/regression/orders.feature', scenarioName: 'An order is placed' };
const CANCELLED: AuditScenarioKey = { featurePath: 'features/regression/orders.feature', scenarioName: 'An order is cancelled' };
const COMPUTED: AuditScenarioKey = { featurePath: 'features/regression/invoices.feature', scenarioName: 'An invoice total is computed' };

const removalFiled = buildAuditDecisionComment({ kind: 'removal_filed', removalIssue: 1502, kept: [PLACED], removed: [CANCELLED, COMPUTED] });
const nothingUnticked = buildAuditDecisionComment({ kind: 'unchanged', reason: AuditUnchangedReason.NothingUnticked, kept: [PLACED, CANCELLED, COMPUTED] });
const notPlanned = buildAuditDecisionComment({ kind: 'unchanged', reason: AuditUnchangedReason.NotPlanned, kept: [PLACED, CANCELLED, COMPUTED] });

describe('buildAuditDecisionComment', () => {
  it('names the removal issue and the counts and records approved', () => {
    expect(removalFiled.split('\n')[0]).toBe(
      '**ADW filed #1502 to remove the 2 scenarios unticked when this Regression Suite audit was closed as completed, with the step definitions they leave unused and the Vocabulary Registry phrases no remaining scenario uses; it keeps the other 1.**',
    );
    expect(removalFiled.trimEnd().endsWith('<!-- adw-proposal-decision:approved -->')).toBe(true);
  });

  it('says nothing was unticked and nothing filed and records approved', () => {
    expect(nothingUnticked.split('\n')[0]).toBe('**No scenario was unticked when this Regression Suite audit was closed as completed, so ADW keeps all 3 and filed nothing.**');
    expect(nothingUnticked.trimEnd().endsWith('<!-- adw-proposal-decision:approved -->')).toBe(true);
  });

  it('says not planned changed nothing and records declined', () => {
    expect(notPlanned.split('\n')[0]).toBe('**This Regression Suite audit was closed as not planned, so ADW changed nothing.**');
    expect(notPlanned.trimEnd().endsWith('<!-- adw-proposal-decision:declined -->')).toBe(true);
  });
});

describe('readDecisionRecord', () => {
  it('reads each audit comment as a decision record', () => {
    expect(readDecisionRecord([removalFiled])).toBe('approved');
    expect(readDecisionRecord([nothingUnticked])).toBe('approved');
    expect(readDecisionRecord(['a reply from the owner', notPlanned])).toBe('declined');
    expect([removalFiled, nothingUnticked, notPlanned].every((comment) => hasDecisionRecord([comment]))).toBe(true);
  });
});
