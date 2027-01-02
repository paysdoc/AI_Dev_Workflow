import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../core', () => ({ log: vi.fn() }));

import { applyOptOut, isOptOutRemembered } from '../classificationOptOut';
import { log } from '../../core';

const REPO = { owner: 'acme', repo: 'target' };
const OTHER_REPO = { owner: 'acme', repo: 'other' };

function makeTracker() {
  return { applyLabel: vi.fn(), commentOnIssue: vi.fn() };
}

function refusingTracker() {
  return { applyLabel: vi.fn(() => { throw new Error('HTTP 403'); }), commentOnIssue: vi.fn() };
}

function labelled(number: number, ...names: string[]) {
  return { number, labels: names.map((name) => ({ name })) };
}

beforeEach(() => {
  vi.mocked(log).mockClear();
});

describe('applyOptOut', () => {
  it('writes adw:none once and posts no comment', () => {
    const tracker = makeTracker();

    applyOptOut(REPO, 1, tracker);

    expect(tracker.applyLabel).toHaveBeenCalledExactlyOnceWith(1, 'adw:none');
    expect(tracker.commentOnIssue).not.toHaveBeenCalled();
  });

  it('does not throw when the label cannot be written, and logs a warning that names the issue', () => {
    expect(() => applyOptOut(REPO, 2, refusingTracker())).not.toThrow();

    expect(log).toHaveBeenCalledWith(expect.stringContaining('Issue #2:'), 'warn');
  });
});

describe('isOptOutRemembered', () => {
  it.each([
    ['was written', 3, makeTracker],
    ['could not be written', 4, refusingTracker],
  ])('remembers an opted-out issue whose label %s', (_case, issueNumber, tracker) => {
    applyOptOut(REPO, issueNumber, tracker());

    expect(isOptOutRemembered(REPO, labelled(issueNumber))).toBe(true);
  });

  it('does not remember an issue that was never opted out', () => {
    expect(isOptOutRemembered(REPO, labelled(5))).toBe(false);
  });

  it('does not remember the same issue number in another repository', () => {
    applyOptOut(REPO, 6, makeTracker());

    expect(isOptOutRemembered(OTHER_REPO, labelled(6))).toBe(false);
  });

  it.each([
    ['adw:chore', 7],
    ['adw:bug', 8],
    ['adw:feature', 9],
    ['adw:pr_review', 10],
  ])('lets go of the issue once it is labelled %s', (label, issueNumber) => {
    applyOptOut(REPO, issueNumber, makeTracker());

    expect(isOptOutRemembered(REPO, labelled(issueNumber, label))).toBe(false);
  });

  it.each([
    { labels: [], issueNumber: 11 },
    { labels: ['hitl'], issueNumber: 12 },
    { labels: ['adw:blocked'], issueNumber: 13 },
    { labels: ['adw:bug', 'adw:feature'], issueNumber: 14 },
  ])('still holds the issue when its labels are $labels', ({ labels, issueNumber }) => {
    applyOptOut(REPO, issueNumber, makeTracker());

    expect(isOptOutRemembered(REPO, labelled(issueNumber, ...labels))).toBe(true);
  });

  it('remembers nothing in a fresh module instance, as after a restart', async () => {
    applyOptOut(REPO, 15, makeTracker());
    vi.resetModules();
    const restarted = await import('../classificationOptOut');

    expect(restarted.isOptOutRemembered(REPO, labelled(15))).toBe(false);
  });
});
