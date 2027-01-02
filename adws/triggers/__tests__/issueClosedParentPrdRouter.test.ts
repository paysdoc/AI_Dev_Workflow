import { describe, it, expect, vi } from 'vitest';
import { Platform } from '@paysdoc/devplatform';
import type { IssueListEntry } from '@paysdoc/devplatform';
import type { LaunchBoundary } from '../../core';
import {
  buildDefaultParentPrdCloseDeps,
  decideParentPrdClose,
  handleIssueClosedParentPrd,
  startParentPrdPassOnClose,
  type ParentPrdCloseDeps,
  type ParentPrdCloseFacts,
} from '../issueClosedParentPrdRouter';
import { buildDefaultDependencyUnblockDeps } from '../issueClosedUnblockRouter';

vi.mock('../../core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../core')>()),
  log: vi.fn(),
}));
vi.mock('../webhookGatekeeper', () => ({ classifyAndSpawnWorkflow: vi.fn(() => Promise.resolve()) }));

const CLOSED = 1300;
const PRD = 1207;
const REPO = { owner: 'acme', repo: 'target', platform: Platform.GitHub };
const OPEN_PRD_ISSUE = { number: PRD, state: 'OPEN', labels: ['adw:none'] };
const NOT_CLOSABLE = 'it is not an open issue labelled adw:none';

function naming(reference: string): string {
  return `## Parent PRD\n\n${reference}\n\n## What to build\n\nSomething.`;
}

const BOUNDARY = { repoId: REPO } as unknown as LaunchBoundary;

function makeDeps(overrides: Partial<ParentPrdCloseDeps> = {}): ParentPrdCloseDeps {
  return {
    fetchIssue: vi.fn().mockResolvedValue(OPEN_PRD_ISSUE),
    listOpenIssues: vi.fn(() => []),
    closeIssue: vi.fn().mockResolvedValue(true),
    logger: vi.fn(),
    ...overrides,
  };
}

function handleClosedChild(body: string, deps: ParentPrdCloseDeps): Promise<void> {
  return handleIssueClosedParentPrd({ number: CLOSED, body }, BOUNDARY, deps);
}

function decide(openIssues: ParentPrdCloseFacts['openIssues'], parentPrd: ParentPrdCloseFacts['parentPrd'] = OPEN_PRD_ISSUE) {
  return decideParentPrdClose({ closedIssueNumber: CLOSED, parentPrd, openIssues, repo: REPO });
}

describe('decideParentPrdClose', () => {
  it('closes an open adw:none PRD Issue that no open issue names', () => {
    expect(decide([])).toEqual({ close: true });
  });

  it('closes it when the other open issues name another PRD Issue, mention it outside ## Parent PRD, or have no body', () => {
    const openIssues = [
      { number: 1301, body: naming('#1199') },
      { number: 1302, body: '## Blocked by\n\n- #1207' },
      { number: 1303 },
      { number: 1304, body: '' },
    ];

    expect(decide(openIssues)).toEqual({ close: true });
  });

  it('keeps it open while other open issues name it, and lists them in the reason', () => {
    const openIssues = [
      { number: 1301, body: naming('#1207') },
      { number: 1302, body: naming('#1199') },
      { number: 1303, body: naming('#1207') },
    ];

    expect(decide(openIssues)).toEqual({ close: false, reason: 'still named by open issue(s) #1301, #1303' });
  });

  it.each(['acme/target#1207', 'ACME/Target#1207'])('counts an open issue that names it as %s', (reference) => {
    expect(decide([{ number: 1301, body: naming(reference) }])).toEqual({ close: false, reason: 'still named by open issue(s) #1301' });
  });

  it('does not count an open issue that names the same number in another repository', () => {
    expect(decide([{ number: 1301, body: naming('acme/other#1207') }])).toEqual({ close: true });
  });

  it('does not count the closed issue itself when the listing still holds it', () => {
    expect(decide([{ number: CLOSED, body: naming('#1207') }])).toEqual({ close: true });
  });

  it.each([[[]], [['adw:feature']], [['prd']]])('never closes an issue labelled %j', (labels: string[]) => {
    expect(decide([], { ...OPEN_PRD_ISSUE, labels })).toEqual({ close: false, reason: NOT_CLOSABLE });
  });

  it.each(['CLOSED', 'closed'])('never closes an issue in state %s', (state) => {
    expect(decide([], { ...OPEN_PRD_ISSUE, state })).toEqual({ close: false, reason: NOT_CLOSABLE });
  });
});

describe('handleIssueClosedParentPrd', () => {
  const LEFT_AS_IT_IS = `Issue #${CLOSED} closed: Parent PRD #${PRD} left as it is`;

  it('closes the PRD Issue with the one-line comment that names the closed issue', async () => {
    const deps = makeDeps();

    await handleClosedChild(naming('#1207'), deps);

    expect(deps.closeIssue).toHaveBeenCalledOnce();
    expect(deps.closeIssue).toHaveBeenCalledWith(1207, 'Closed by ADW: #1300 was the last open Issue naming this PRD as its Parent PRD.');
  });

  it('resolves the qualified form acme/target#1207 like #1207', async () => {
    const deps = makeDeps();

    await handleClosedChild(naming('acme/target#1207'), deps);

    expect(deps.fetchIssue).toHaveBeenCalledWith(PRD);
    expect(deps.closeIssue).toHaveBeenCalledWith(PRD, expect.any(String));
  });

  it.each([
    ['no ## Parent PRD section', '## What to build\n\nSomething.'],
    ['an empty section', naming('')],
    ['a file path', naming('docs/prd/some-prd.md')],
    ['a reference to another repository', naming('acme/other#1207')],
    ['an empty body', ''],
  ])('fetches, lists and closes nothing for %s', async (_description, body) => {
    const deps = makeDeps();

    await handleClosedChild(body, deps);

    expect(deps.fetchIssue).not.toHaveBeenCalled();
    expect(deps.listOpenIssues).not.toHaveBeenCalled();
    expect(deps.closeIssue).not.toHaveBeenCalled();
  });

  it.each([
    ['already closed', { ...OPEN_PRD_ISSUE, state: 'CLOSED' }],
    ['not labelled adw:none', { ...OPEN_PRD_ISSUE, labels: ['adw:feature'] }],
  ])('lists and closes nothing when the Parent PRD is %s', async (_description, parentPrd) => {
    const deps = makeDeps({ fetchIssue: vi.fn().mockResolvedValue(parentPrd) });

    await handleClosedChild(naming('#1207'), deps);

    expect(deps.listOpenIssues).not.toHaveBeenCalled();
    expect(deps.closeIssue).not.toHaveBeenCalled();
    expect(deps.logger).toHaveBeenCalledWith(`${LEFT_AS_IT_IS}: ${NOT_CLOSABLE}`);
  });

  it('closes nothing while another open issue names the PRD Issue, and logs which', async () => {
    const deps = makeDeps({ listOpenIssues: () => [{ number: 1301, body: naming('#1207') }] });

    await handleClosedChild(naming('#1207'), deps);

    expect(deps.closeIssue).not.toHaveBeenCalled();
    expect(deps.logger).toHaveBeenCalledWith(`${LEFT_AS_IT_IS}: still named by open issue(s) #1301`);
  });

  it('logs a warning and no success when the tracker answers that it closed nothing', async () => {
    const deps = makeDeps({ closeIssue: vi.fn().mockResolvedValue(false) });

    await handleClosedChild(naming('#1207'), deps);

    expect(deps.logger).toHaveBeenCalledWith(expect.stringContaining('not closed'), 'warn');
    expect(deps.logger).not.toHaveBeenCalledWith(expect.anything(), 'success');
  });
});

describe('buildDefaultParentPrdCloseDeps', () => {
  it('lists the open issues with the query of the dependency unblock', () => {
    const listIssues = vi.fn((): IssueListEntry[] => []);
    const boundary = { repoId: REPO, providers: { issueTracker: { listIssues } } } as unknown as LaunchBoundary;

    buildDefaultParentPrdCloseDeps(boundary).listOpenIssues();
    buildDefaultDependencyUnblockDeps(boundary).listOpenIssues();

    expect(listIssues).toHaveBeenCalledTimes(2);
    expect(listIssues.mock.calls[0]).toEqual(listIssues.mock.calls[1]);
  });
});

describe('startParentPrdPassOnClose', () => {
  const FAILURE = new Error('forge down');

  function start(deps?: ParentPrdCloseDeps, onFailure: (error: unknown) => void = vi.fn(), boundary: LaunchBoundary = BOUNDARY): void {
    startParentPrdPassOnClose({ issueNumber: CLOSED, issueBody: naming('#1207'), boundary, onFailure }, deps);
  }

  it('returns before the first forge call', async () => {
    const deps = makeDeps();

    start(deps);

    expect(deps.fetchIssue).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(deps.closeIssue).toHaveBeenCalled());
  });

  it.each<[string, Partial<ParentPrdCloseDeps>]>([
    ['fetchIssue', { fetchIssue: () => Promise.reject(FAILURE) }],
    [
      'listOpenIssues',
      {
        listOpenIssues: () => {
          throw FAILURE;
        },
      },
    ],
    ['closeIssue', { closeIssue: () => Promise.reject(FAILURE) }],
  ])('hands a %s failure to onFailure', async (_call, overrides) => {
    const onFailure = vi.fn();

    start(makeDeps(overrides), onFailure);

    await vi.waitFor(() => expect(onFailure).toHaveBeenCalledWith(FAILURE));
    expect(onFailure).toHaveBeenCalledOnce();
  });

  it('hands a provider mint that throws to onFailure instead of throwing', async () => {
    const boundary = {
      repoId: REPO,
      get providers(): never {
        throw FAILURE;
      },
    } as unknown as LaunchBoundary;
    const onFailure = vi.fn();

    expect(() => start(undefined, onFailure, boundary)).not.toThrow();

    await vi.waitFor(() => expect(onFailure).toHaveBeenCalledWith(FAILURE));
  });
});
