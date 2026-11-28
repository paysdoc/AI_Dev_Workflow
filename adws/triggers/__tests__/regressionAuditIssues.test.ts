import { describe, it, expect, vi } from 'vitest';
import type { IssueListEntry, IssueListQuery } from '@paysdoc/devplatform';
import { fileLabelledIssue, listAuditRemovalIssues, listRegressionAudits } from '../regressionAuditIssues';

const AUDIT_LABELS = [{ name: 'adw:none' }, { name: 'regression-audit' }];
const SPEC = { title: 'Regression Suite audit 2026-11-28: 2 scenarios', body: '## Regression Suite audit', labels: ['adw:none', 'regression-audit'] };
const UNLABELLED = 'ADW could not label this issue, so it was closed.';

/** A forge whose search answers each query string with its own listing. */
function trackerSearching(listings: Readonly<Record<string, readonly IssueListEntry[]>>) {
  return { listIssues: vi.fn((query: IssueListQuery): readonly IssueListEntry[] => listings[query.search ?? ''] ?? []) };
}

function filingTracker(failingLabel?: string, closeFails = false) {
  const events: string[] = [];
  return {
    events,
    createIssue: vi.fn((title: string): number => {
      events.push(`create ${title}`);
      return 1480;
    }),
    applyLabel: vi.fn((issueNumber: number, label: string): void => {
      if (label === failingLabel) throw new Error(`label ${label} refused`);
      events.push(`label #${issueNumber} ${label}`);
    }),
    closeIssue: vi.fn(async (issueNumber: number, comment?: string): Promise<boolean> => {
      if (closeFails) throw new Error('close refused');
      events.push(`close #${issueNumber}: ${comment}`);
      return true;
    }),
  };
}

describe('listRegressionAudits', () => {
  it('lists by the regression-audit label with comments and close reasons, keeping only issues that carry the label', () => {
    const tracker = trackerSearching({
      'label:"regression-audit"': [
        { number: 1480, body: 'audit one', state: 'CLOSED', labels: AUDIT_LABELS, createdAt: '2026-11-01T00:00:00Z', comments: [{ body: 'looks good' }] },
        { number: 1481, body: 'audit two', state: 'OPEN', labels: AUDIT_LABELS, createdAt: '2026-11-02T00:00:00Z' },
        { number: 1482, body: 'mentions regression-audit', state: 'CLOSED', labels: [{ name: 'adw:none' }], createdAt: '2026-11-03T00:00:00Z' },
        { number: 1483, body: null as unknown as string, state: 'CLOSED', labels: AUDIT_LABELS, createdAt: '2026-11-04T00:00:00Z' },
      ],
      'label:"regression-audit" reason:"not planned"': [{ number: 1483, labels: AUDIT_LABELS }],
      'label:"regression-audit" reason:completed': [{ number: 1480, labels: AUDIT_LABELS }, { number: 1482, labels: [] }],
    });

    expect(listRegressionAudits(tracker)).toEqual([
      { number: 1480, body: 'audit one', state: 'CLOSED', createdAt: '2026-11-01T00:00:00Z', closeReason: 'completed', comments: ['looks good'] },
      { number: 1481, body: 'audit two', state: 'OPEN', createdAt: '2026-11-02T00:00:00Z', closeReason: 'unread', comments: [] },
      { number: 1483, body: '', state: 'CLOSED', createdAt: '2026-11-04T00:00:00Z', closeReason: 'not_planned', comments: [] },
    ]);
    expect(tracker.listIssues).toHaveBeenNthCalledWith(1, { fields: ['number', 'body', 'state', 'labels', 'createdAt', 'comments'], state: 'all', search: 'label:"regression-audit"', limit: 100 });
    expect(tracker.listIssues).toHaveBeenNthCalledWith(2, { fields: ['number', 'labels'], state: 'closed', search: 'label:"regression-audit" reason:"not planned"', limit: 100 });
    expect(tracker.listIssues).toHaveBeenNthCalledWith(3, { fields: ['number', 'labels'], state: 'closed', search: 'label:"regression-audit" reason:completed', limit: 100 });
    expect(() => listRegressionAudits({ listIssues: vi.fn(() => { throw new Error('forge down'); }) })).toThrow('forge down');
  });
});

describe('listAuditRemovalIssues', () => {
  it('lists by the regression-audit-removal label in state all', () => {
    const tracker = trackerSearching({
      'label:"regression-audit-removal"': [
        { number: 1490, body: 'Removes: Regression Suite audit #1480', state: 'CLOSED', labels: [{ name: 'adw:chore' }, { name: 'regression-audit-removal' }] },
        { number: 1491, body: 'Removes: Regression Suite audit #1481', state: 'OPEN', labels: [{ name: 'adw:chore' }] },
      ],
    });

    expect(listAuditRemovalIssues(tracker)).toEqual([{ number: 1490, body: 'Removes: Regression Suite audit #1480', state: 'CLOSED' }]);
    expect(tracker.listIssues).toHaveBeenCalledWith({ fields: ['number', 'body', 'state', 'labels'], state: 'all', search: 'label:"regression-audit-removal"', limit: 100 });
  });
});

describe('fileLabelledIssue', () => {
  it('applies the labels in order and returns the number', async () => {
    const tracker = filingTracker();
    await expect(fileLabelledIssue(tracker, SPEC, UNLABELLED, vi.fn(), 'regressionAudit')).resolves.toBe(1480);
    expect(tracker.events).toEqual([`create ${SPEC.title}`, 'label #1480 adw:none', 'label #1480 regression-audit']);
    expect(tracker.createIssue).toHaveBeenCalledWith(SPEC.title, SPEC.body);
  });

  it('closes the issue with the comment and rethrows when a label fails', async () => {
    const tracker = filingTracker('regression-audit');
    await expect(fileLabelledIssue(tracker, SPEC, UNLABELLED, vi.fn(), 'regressionAudit')).rejects.toThrow('label regression-audit refused');
    expect(tracker.events).toEqual([`create ${SPEC.title}`, 'label #1480 adw:none', `close #1480: ${UNLABELLED}`]);
  });

  it('still rethrows the label error when the close fails, logging it', async () => {
    const tracker = filingTracker('adw:none', true);
    const log = vi.fn();
    await expect(fileLabelledIssue(tracker, SPEC, UNLABELLED, log, 'regressionAudit')).rejects.toThrow('label adw:none refused');
    expect(log).toHaveBeenCalledWith(expect.stringContaining('regressionAudit: could not close the unlabelled issue #1480: Error: close refused'), 'error');
  });
});
