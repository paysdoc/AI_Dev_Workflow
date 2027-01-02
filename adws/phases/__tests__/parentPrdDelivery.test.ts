import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { Issue, IssueTracker } from '@paysdoc/devplatform';
import { isAdwComment } from '../../core/workflowCommentParsing';
import { formatParentPrdWarningComment } from '../../forge/workflowCommentsIssue';
import {
  deliverParentPrd,
  deliverParentPrdForWorkflow,
  ParentPrdNotDelivered,
  type ParentPrdWorkflowConfig,
} from '../parentPrdDelivery';

const REPO = { owner: 'acme', repo: 'widgets' };
const ISSUE_NUMBER = 7;
const PRD_NUMBER = 42;
const PRD_FILE = `specs/parent-prd-${PRD_NUMBER}.md`;
const PRD_BODY = '## Dashboard\n\nThe dashboard shows how many widgets the store holds.';

const bodyNaming = (reference: string): string => `## Parent PRD\n\n${reference}\n\n## What to build\n\nSomething.`;
const NAMING_THE_PRD = bodyNaming(`#${PRD_NUMBER}`);

function prdIssue(overrides: Partial<Issue> = {}): Issue {
  return {
    id: 'I_42',
    number: PRD_NUMBER,
    title: 'PRD: the widget dashboard',
    body: PRD_BODY,
    state: 'OPEN',
    author: 'tester',
    labels: [],
    comments: [],
    createdAt: '2026-01-01T00:00:00Z',
    url: `https://github.com/acme/widgets/issues/${PRD_NUMBER}`,
    ...overrides,
  };
}

let worktree: string;
let stateDir: string;
let fetchIssue: Mock<IssueTracker['fetchIssue']>;
let commentOnIssue: Mock<IssueTracker['commentOnIssue']>;

const inWorktree = (relativePath: string): string => path.join(worktree, relativePath);
const written = (): string => fs.readFileSync(inWorktree(PRD_FILE), 'utf-8');
const nothingWritten = (): boolean => !fs.existsSync(inWorktree('specs'));

function deliver(issueBody: string = NAMING_THE_PRD) {
  return deliverParentPrd({ issueBody, repo: REPO, issueTracker: { fetchIssue }, worktreePath: worktree });
}

function workflowConfig(issueBody: string, overrides: Partial<ParentPrdWorkflowConfig> = {}): ParentPrdWorkflowConfig {
  return {
    adwId: 'abc123',
    issueNumber: ISSUE_NUMBER,
    issue: { body: issueBody, comments: [] },
    worktreePath: worktree,
    orchestratorStatePath: stateDir,
    repoContext: { repoId: REPO, issueTracker: { fetchIssue, commentOnIssue } },
    ...overrides,
  };
}

const UNRESOLVED_BODY = bodyNaming('docs/prd/dashboard.md');
const UNRESOLVED_DETAIL = 'the `## Parent PRD` section names no issue as `#N` or `owner/repo#N`';

function workflowConfigWithComment(issueBody: string, commentBody: string): ParentPrdWorkflowConfig {
  const comment = { id: '1', body: commentBody, author: 'tester', createdAt: '2026-01-02T00:00:00Z' };
  return workflowConfig(issueBody, { issue: { body: issueBody, comments: [comment] } });
}

beforeEach(() => {
  worktree = fs.mkdtempSync(path.join(os.tmpdir(), 'adw-parent-prd-'));
  stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adw-parent-prd-state-'));
  fetchIssue = vi.fn<IssueTracker['fetchIssue']>().mockResolvedValue(prdIssue());
  commentOnIssue = vi.fn<IssueTracker['commentOnIssue']>();
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(worktree, { recursive: true, force: true });
  fs.rmSync(stateDir, { recursive: true, force: true });
});

describe('deliverParentPrd — a reference that resolves', () => {
  it('writes the body of the PRD issue named by #N to specs/parent-prd-N.md in the worktree and returns that relative path', async () => {
    await expect(deliver()).resolves.toEqual({ delivered: true, prdIssueNumber: PRD_NUMBER, path: PRD_FILE });

    expect(written()).toBe(PRD_BODY);
  });

  it('fetches the named issue once, through the injected issue tracker', async () => {
    await deliver();

    expect(fetchIssue).toHaveBeenCalledTimes(1);
    expect(fetchIssue).toHaveBeenCalledWith(PRD_NUMBER);
  });

  it('resolves a closed PRD issue like an open one', async () => {
    fetchIssue.mockResolvedValue(prdIssue({ state: 'CLOSED' }));

    await expect(deliver()).resolves.toMatchObject({ delivered: true, path: PRD_FILE });
    expect(written()).toBe(PRD_BODY);
  });

  it("writes only the body: the PRD issue's title and comments are not in the file", async () => {
    const comment = { id: '1', body: 'A comment on the PRD', author: 'tester', createdAt: '2026-01-02T00:00:00Z' };
    fetchIssue.mockResolvedValue(prdIssue({ title: 'PRD title', comments: [comment] }));

    await deliver();

    expect(written()).toBe(PRD_BODY);
  });

  it('creates specs/ when the worktree has none', async () => {
    expect(nothingWritten()).toBe(true);

    await deliver();

    expect(fs.statSync(inWorktree('specs')).isDirectory()).toBe(true);
  });

  it('replaces a file an earlier run left with the body fetched now', async () => {
    fs.mkdirSync(inWorktree('specs'));
    fs.writeFileSync(inWorktree(PRD_FILE), 'The PRD as an earlier run read it, which was longer than it is now.\n'.repeat(3), 'utf-8');

    await deliver();

    expect(written()).toBe(PRD_BODY);
  });

  it('delivers an empty body as an empty file, without judging the referenced issue', async () => {
    fetchIssue.mockResolvedValue(prdIssue({ body: '', labels: ['adw:none'] }));

    await expect(deliver()).resolves.toMatchObject({ delivered: true });
    expect(written()).toBe('');
  });
});

describe('deliverParentPrd — nothing delivered', () => {
  it('returns no_section and fetches and writes nothing for a body without the heading', async () => {
    await expect(deliver('## What to build\n\nSomething about #42.')).resolves.toMatchObject({
      delivered: false,
      reason: ParentPrdNotDelivered.NoSection,
    });

    expect(fetchIssue).not.toHaveBeenCalled();
    expect(nothingWritten()).toBe(true);
  });

  it.each([
    ['an empty section', '## Parent PRD\n\n## What to build', 'the `## Parent PRD` section is empty'],
    ['a file path', bodyNaming('docs/prd/dashboard.md'), 'the `## Parent PRD` section names no issue as `#N` or `owner/repo#N`'],
    ['another repository', bodyNaming('other/repo#5'), 'the `## Parent PRD` section names `other/repo#5`, an issue of another repository'],
  ])('returns no_resolvable_reference and fetches and writes nothing: %s', async (_label, issueBody, detail) => {
    await expect(deliver(issueBody)).resolves.toEqual({
      delivered: false,
      reason: ParentPrdNotDelivered.NoResolvableReference,
      detail,
    });

    expect(fetchIssue).not.toHaveBeenCalled();
    expect(nothingWritten()).toBe(true);
  });

  it('returns fetch_failed naming the issue when the issue tracker rejects, and writes nothing', async () => {
    fetchIssue.mockRejectedValue(new Error('Failed to fetch issue #42: not found'));

    await expect(deliver()).resolves.toEqual({
      delivered: false,
      reason: ParentPrdNotDelivered.FetchFailed,
      detail: 'issue `#42`, named under `## Parent PRD`, could not be fetched',
    });

    expect(nothingWritten()).toBe(true);
  });

  it('returns write_failed when the file cannot be written', async () => {
    fs.writeFileSync(inWorktree('specs'), 'a file where the directory should be', 'utf-8');

    await expect(deliver()).resolves.toEqual({
      delivered: false,
      reason: ParentPrdNotDelivered.WriteFailed,
      detail: `the body of issue \`#42\` could not be written to \`${PRD_FILE}\``,
    });
  });
});

describe('deliverParentPrdForWorkflow', () => {
  it('returns the delivered path and posts nothing', async () => {
    await expect(deliverParentPrdForWorkflow(workflowConfig(NAMING_THE_PRD))).resolves.toBe(PRD_FILE);

    expect(written()).toBe(PRD_BODY);
    expect(commentOnIssue).not.toHaveBeenCalled();
  });

  it('returns nothing, fetches nothing and posts nothing for an issue without a ## Parent PRD section', async () => {
    await expect(deliverParentPrdForWorkflow(workflowConfig('## What to build\n\nSomething.'))).resolves.toBeUndefined();

    expect(fetchIssue).not.toHaveBeenCalled();
    expect(commentOnIssue).not.toHaveBeenCalled();
  });

  it('posts exactly one warning line, an ADW comment, and returns nothing when the section names no issue of this repository', async () => {
    await expect(deliverParentPrdForWorkflow(workflowConfig(bodyNaming('other/repo#5')))).resolves.toBeUndefined();

    expect(fetchIssue).not.toHaveBeenCalled();
    expect(commentOnIssue).toHaveBeenCalledTimes(1);
    expect(commentOnIssue).toHaveBeenCalledWith(
      ISSUE_NUMBER,
      formatParentPrdWarningComment('abc123', 'the `## Parent PRD` section names `other/repo#5`, an issue of another repository'),
    );
    expect(isAdwComment(String(commentOnIssue.mock.calls[0][1]))).toBe(true);
  });

  it('posts exactly one warning line when the fetch fails', async () => {
    fetchIssue.mockRejectedValue(new Error('Failed to fetch issue #42: not found'));

    await expect(deliverParentPrdForWorkflow(workflowConfig(NAMING_THE_PRD))).resolves.toBeUndefined();

    expect(commentOnIssue).toHaveBeenCalledTimes(1);
    expect(commentOnIssue.mock.calls[0][1]).toContain('issue `#42`, named under `## Parent PRD`, could not be fetched');
  });

  it('does not throw when posting the warning fails', async () => {
    commentOnIssue.mockImplementation(() => {
      throw new Error('gh: rate limited');
    });

    await expect(deliverParentPrdForWorkflow(workflowConfig(bodyNaming('docs/prd/dashboard.md')))).resolves.toBeUndefined();
    expect(commentOnIssue).toHaveBeenCalledTimes(1);
  });

  it('returns nothing and calls nothing without a repo context', async () => {
    const config = workflowConfig(NAMING_THE_PRD, { repoContext: undefined });

    await expect(deliverParentPrdForWorkflow(config)).resolves.toBeUndefined();

    expect(fetchIssue).not.toHaveBeenCalled();
    expect(commentOnIssue).not.toHaveBeenCalled();
    expect(nothingWritten()).toBe(true);
  });

  it('shares one delivery between two calls on one config made before the first settles', async () => {
    const config = workflowConfig(NAMING_THE_PRD);

    await expect(Promise.all([deliverParentPrdForWorkflow(config), deliverParentPrdForWorkflow(config)])).resolves.toEqual([PRD_FILE, PRD_FILE]);

    expect(fetchIssue).toHaveBeenCalledTimes(1);
  });

  it('answers a later call on the same config without fetching again', async () => {
    const config = workflowConfig(NAMING_THE_PRD);

    await deliverParentPrdForWorkflow(config);
    await expect(deliverParentPrdForWorkflow(config)).resolves.toBe(PRD_FILE);

    expect(fetchIssue).toHaveBeenCalledTimes(1);
  });

  it('posts one warning for two calls on one config', async () => {
    const config = workflowConfig(bodyNaming('docs/prd/dashboard.md'));

    await expect(Promise.all([deliverParentPrdForWorkflow(config), deliverParentPrdForWorkflow(config)])).resolves.toEqual([undefined, undefined]);

    expect(commentOnIssue).toHaveBeenCalledTimes(1);
  });

  it('posts no second warning when an earlier run of the workflow left the same one on the issue', async () => {
    const config = workflowConfigWithComment(UNRESOLVED_BODY, formatParentPrdWarningComment('abc123', UNRESOLVED_DETAIL));

    await expect(deliverParentPrdForWorkflow(config)).resolves.toBeUndefined();

    expect(commentOnIssue).not.toHaveBeenCalled();
  });

  it.each([
    ['one of another ADW ID', formatParentPrdWarningComment('def456', UNRESOLVED_DETAIL)],
    ['one of this ADW ID with another reason', formatParentPrdWarningComment('abc123', 'the `## Parent PRD` section is empty')],
  ])('still posts the warning when the issue carries a different one: %s', async (_label, earlier) => {
    await expect(deliverParentPrdForWorkflow(workflowConfigWithComment(UNRESOLVED_BODY, earlier))).resolves.toBeUndefined();

    expect(commentOnIssue).toHaveBeenCalledTimes(1);
    expect(commentOnIssue).toHaveBeenCalledWith(ISSUE_NUMBER, formatParentPrdWarningComment('abc123', UNRESOLVED_DETAIL));
  });
});
