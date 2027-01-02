import { describe, it, expect } from 'vitest';
import type { Issue, IssueComment } from '@paysdoc/devplatform';
import { formatPlanAgentArgs } from '../planAgent';

const comment = (id: string, body: string): IssueComment => ({ id, body, author: 'tester', createdAt: `2026-01-0${id}T00:00:00Z` });

const ADW_COMMENT = '## :rocket: ADW Workflow Started\n\n**ADW ID:** `abc123`\n\n<!-- adw-bot -->';

function issueWith(comments: IssueComment[] = []): Issue {
  return {
    id: 'I_7',
    number: 7,
    title: 'Show the widget count',
    body: '## Parent PRD\n\n#42',
    state: 'OPEN',
    author: 'tester',
    labels: ['adw:feature'],
    comments,
    createdAt: '2026-01-01T00:00:00Z',
    url: 'https://github.com/acme/widgets/issues/7',
  };
}

describe('formatPlanAgentArgs', () => {
  it('passes the issue number, the ADW ID, the issue JSON and the Parent PRD path, in that order', () => {
    const args = formatPlanAgentArgs(issueWith(), 'abc123', 'specs/parent-prd-42.md');

    expect(args).toHaveLength(4);
    expect(args[0]).toBe('7');
    expect(args[1]).toBe('abc123');
    expect(JSON.parse(args[2])).toMatchObject({ number: 7, title: 'Show the widget count', body: '## Parent PRD\n\n#42' });
    expect(args[3]).toBe('specs/parent-prd-42.md');
  });

  it('passes an empty fourth argument when no Parent PRD was delivered', () => {
    expect(formatPlanAgentArgs(issueWith(), 'abc123', undefined)).toHaveLength(4);
    expect(formatPlanAgentArgs(issueWith(), 'abc123', undefined)[3]).toBe('');
  });

  it('builds the issue JSON as before: ADW comments are left out and the latest ## Continue content is the actionable comment', () => {
    const comments = [
      comment('1', '## Continue\n\nAn older directive'),
      comment('2', 'A remark'),
      comment('3', '## Continue\n\nUse the existing cache'),
      comment('4', ADW_COMMENT),
    ];

    const [, , issueJson] = formatPlanAgentArgs(issueWith(comments), undefined, undefined);
    const parsed = JSON.parse(issueJson);

    expect(Object.keys(parsed)).toEqual(['number', 'title', 'body', 'state', 'author', 'labels', 'createdAt', 'comments', 'actionableComment']);
    expect(parsed.comments.map((c: IssueComment) => c.body)).toEqual([comments[0].body, comments[1].body, comments[2].body]);
    expect(parsed.actionableComment).toBe('Use the existing cache');
    expect(formatPlanAgentArgs(issueWith(), undefined, undefined)[1]).toBe('adw-unknown');
  });
});
