import { describe, expect, it } from 'vitest';
import { bodyLinksIssue } from '../../forge/issueLinkMarker';
import type { AuditScenarioKey } from '../regressionAudit.ts';
import { AUDIT_REMOVAL_MARKER_PREFIX, auditRemovalIssueFor, buildAuditRemovalIssue } from '../regressionAuditRemoval.ts';

const AUDIT = 1480;
const ORDERS = 'features/regression/orders.feature';
const INVOICES = 'features/regression/invoices.feature';
const CANCELLED: AuditScenarioKey = { featurePath: ORDERS, scenarioName: 'An order is cancelled' };
const COMPUTED: AuditScenarioKey = { featurePath: INVOICES, scenarioName: 'An invoice total is computed' };
const REFUNDED: AuditScenarioKey = { featurePath: ORDERS, scenarioName: 'An order is refunded' };

const spec = buildAuditRemovalIssue({ auditNumber: AUDIT, removed: [CANCELLED, COMPUTED, REFUNDED] });

function sectionOf(body: string, heading: string): string {
  const lines = body.split('\n');
  const start = lines.indexOf(heading);
  const end = lines.findIndex((line, index) => index > start && line.startsWith('## '));
  return lines.slice(start + 1, end === -1 ? undefined : end).join('\n');
}

describe('buildAuditRemovalIssue', () => {
  it('opens the body with the marker line of the audit', () => {
    expect(spec.body.split('\n')[0]).toBe(`${AUDIT_REMOVAL_MARKER_PREFIX}${AUDIT}`);
    expect(AUDIT_REMOVAL_MARKER_PREFIX).toBe('Removes: Regression Suite audit #');
    expect(spec.body).toContain(`closing it as completed with the scenarios below unticked`);
    expect(spec.body).toContain('merges without a further human gate once the test and review phases pass');
  });

  it('lists the scenarios grouped by feature file in first-appearance order', () => {
    expect(sectionOf(spec.body, '## Scenarios to remove').trim().split('\n')).toEqual([
      `### \`${ORDERS}\``,
      '',
      '- `An order is cancelled`',
      '- `An order is refunded`',
      '',
      `### \`${INVOICES}\``,
      '',
      '- `An invoice total is computed`',
    ]);
  });

  it('instructs deleting the listed scenarios and a file left empty, the unused step definitions with their helpers, and pruning the Vocabulary Registry, and writing no scenario or unit test', () => {
    const steps = sectionOf(spec.body, '## What to do');
    expect(steps).toContain('Delete each scenario listed above from its feature file: every scenario of that name in that file.');
    expect(steps).toContain('Delete a feature file that is left with no scenario.');
    expect(steps).toContain('Delete the step definitions that no remaining feature file uses');
    expect(steps).toContain('with the helpers, fixtures and imports only they used');
    expect(steps).toContain("dry run");
    expect(steps).toContain("Prune the Vocabulary Registry, the file that `## Vocabulary Registry` of `.adw/scenarios.md` names, to the phrases a remaining Regression Suite scenario's steps still use.");
    expect(steps).toContain('Write no new scenario and no unit test.');
  });

  it('says a listed scenario already gone needs nothing and every unlisted scenario stays', () => {
    const steps = sectionOf(spec.body, '## What to do');
    expect(steps).toContain('Leave every scenario not listed as it is.');
    expect(steps).toContain('A listed scenario that is already gone from the default branch needs nothing.');
  });

  it('lists each feature file once under Touched Files', () => {
    expect(sectionOf(spec.body, '## Touched Files').trim().split('\n')).toEqual([`- \`${ORDERS}\``, `- \`${INVOICES}\``]);
  });

  it('labels it adw:chore then regression-audit-removal and never hitl', () => {
    expect(spec.labels).toEqual(['adw:chore', 'regression-audit-removal']);
    expect(spec.labels).not.toContain('hitl');
  });

  it('titles it with the count, singular for one', () => {
    expect(spec.title).toBe(`chore: remove 3 scenarios from the Regression Suite after Regression Suite audit #${AUDIT}`);
    expect(buildAuditRemovalIssue({ auditNumber: 7, removed: [COMPUTED] }).title).toBe('chore: remove 1 scenario from the Regression Suite after Regression Suite audit #7');
  });

  it('writes no Closes or Implements before an issue reference', () => {
    expect(bodyLinksIssue(spec.body, AUDIT)).toBe(false);
    expect(spec.body).not.toMatch(/(Closes|Implements)\s+([\w.-]+\/[\w.-]+)?#\d/);
  });

  it('shows names holding backticks in code spans', () => {
    const ticked: AuditScenarioKey = { featurePath: ORDERS, scenarioName: 'The `total` is shown' };
    expect(buildAuditRemovalIssue({ auditNumber: AUDIT, removed: [ticked] }).body).toContain('- `` The `total` is shown ``');
  });
});

describe('auditRemovalIssueFor', () => {
  const body = (audit: number): string => buildAuditRemovalIssue({ auditNumber: audit, removed: [COMPUTED] }).body;

  it("returns the lowest-numbered issue, open or closed, with exactly that audit's marker line", () => {
    const issues = [
      { number: 30, body: body(AUDIT), state: 'OPEN' },
      { number: 21, body: body(AUDIT), state: 'CLOSED' },
      { number: 5, body: body(AUDIT + 1) },
      { number: 3, body: `Mentions ${AUDIT_REMOVAL_MARKER_PREFIX}${AUDIT} in passing` },
    ];
    expect(auditRemovalIssueFor(AUDIT, issues)?.number).toBe(21);
  });

  it('does not match #12 for #123', () => {
    expect(auditRemovalIssueFor(12, [{ number: 40, body: body(123) }])).toBeNull();
    expect(auditRemovalIssueFor(123, [{ number: 41, body: body(12) }])).toBeNull();
  });

  it('returns null when none matches', () => {
    expect(auditRemovalIssueFor(AUDIT, [])).toBeNull();
  });
});
