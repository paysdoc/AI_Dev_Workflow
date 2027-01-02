import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type * as http from 'http';

const { auditPassMock, promotionPassMock, handleIssueClosedEventMock, reportWebhookEventFailureMock, fetchIssueMock, listIssuesMock, closeIssueMock } = vi.hoisted(() => ({
  auditPassMock: vi.fn((_deps: unknown): Promise<unknown> => Promise.resolve({ kind: 'skipped', reason: 'nothing_to_decide' })),
  promotionPassMock: vi.fn((_deps: unknown): Promise<unknown> => Promise.resolve({ kind: 'skipped', reason: 'nothing_to_decide' })),
  handleIssueClosedEventMock: vi.fn((..._args: unknown[]) => Promise.resolve({ status: 'cleaned', worktreesRemoved: 0, branchDeleted: false })),
  reportWebhookEventFailureMock: vi.fn(),
  fetchIssueMock: vi.fn(),
  listIssuesMock: vi.fn(),
  closeIssueMock: vi.fn(),
}));

vi.mock('../regressionAuditDecisionPass', () => ({ runRegressionAuditDecisionPass: auditPassMock }));
vi.mock('../promotionDecisionPass', () => ({ runPromotionDecisionPass: promotionPassMock }));
vi.mock('../webhookHandlers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../webhookHandlers')>()),
  handleIssueClosedEvent: handleIssueClosedEventMock,
}));
vi.mock('../webhookGatekeeper', () => ({
  classifyAndSpawnWorkflow: vi.fn(() => Promise.resolve()),
  ensureCronProcess: vi.fn(),
  spawnDetached: vi.fn(),
  logDeferral: vi.fn(),
  closeAbandonedDependents: vi.fn(),
}));
vi.mock('../webhookEventBoundary', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../webhookEventBoundary')>()),
  reportWebhookEventFailure: reportWebhookEventFailureMock,
}));
vi.mock('../../core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../core')>()),
  log: vi.fn(),
}));

import { dispatchWebhookEvent } from '../trigger_webhook';
import { Platform } from '@paysdoc/devplatform';
import type { LaunchBoundary } from '../../core';
import type { TargetRepoInfo } from '../../types/issueTypes';

const ISSUE = 117;
const TARGET_REPOSITORY = { full_name: 'acme/target', clone_url: 'https://example.invalid/acme/target.git' };

const boundary = {
  repoId: { owner: 'acme', repo: 'target', platform: Platform.GitHub },
  providers: { issueTracker: { fetchIssue: fetchIssueMock, listIssues: listIssuesMock, closeIssue: closeIssueMock } },
} as unknown as LaunchBoundary;

function mintForTarget(targetRepo: TargetRepoInfo | null): LaunchBoundary | undefined {
  return targetRepo?.owner === 'acme' && targetRepo.repo === 'target' ? boundary : undefined;
}

interface Delivery {
  readonly action?: string;
  readonly labels?: readonly string[];
  readonly repository?: Record<string, unknown> | null;
  readonly body?: string | null;
}

function dispatchIssueEvent({ action = 'closed', labels = [], repository = TARGET_REPOSITORY, body }: Delivery): unknown {
  const payload = {
    action,
    issue: { number: ISSUE, state: 'closed', state_reason: 'completed', labels: labels.map((name) => ({ name })), body },
    ...(repository === null ? {} : { repository }),
  };
  const req = { headers: { 'x-github-event': 'issues' } } as unknown as http.IncomingMessage;
  let responseBody: unknown;
  const res = { writeHead: () => res, end: (json: string) => { responseBody = JSON.parse(json); } } as unknown as http.ServerResponse;

  dispatchWebhookEvent(req, res, Buffer.from(JSON.stringify(payload)), mintForTarget);
  return responseBody;
}

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('GITHUB_WEBHOOK_SECRET', '');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('dispatchWebhookEvent — issues.closed and the decision passes', () => {
  it("an issues.closed event for a regression-audit issue runs the audit decision pass with the boundary minted for the event's repository, and no promotion pass", async () => {
    dispatchIssueEvent({ labels: ['adw:none', 'regression-audit'] });

    await vi.waitFor(() => expect(auditPassMock).toHaveBeenCalledWith({ boundary }));
    await settle();
    expect(auditPassMock).toHaveBeenCalledOnce();
    expect(promotionPassMock).not.toHaveBeenCalled();
  });

  it('an issues.closed event for a promotion-proposal issue runs the promotion decision pass with that boundary, and no audit pass', async () => {
    dispatchIssueEvent({ labels: ['adw:none', 'promotion-proposal'] });

    await vi.waitFor(() => expect(promotionPassMock).toHaveBeenCalledWith({ boundary }));
    await settle();
    expect(promotionPassMock).toHaveBeenCalledOnce();
    expect(auditPassMock).not.toHaveBeenCalled();
  });

  it('an issues.closed event for an issue with neither label runs neither pass', async () => {
    dispatchIssueEvent({ labels: ['adw:feature'] });
    await settle();

    expect(auditPassMock).not.toHaveBeenCalled();
    expect(promotionPassMock).not.toHaveBeenCalled();
  });

  it('still hands every closed issue to the closed-issue cleanup and answers processing', async () => {
    const response = dispatchIssueEvent({ labels: ['regression-audit'] });

    expect(response).toEqual({ status: 'processing', issue: ISSUE });
    expect(handleIssueClosedEventMock).toHaveBeenCalledWith(ISSUE, boundary, expect.any(String), ['--target-repo', 'acme/target', '--clone-url', TARGET_REPOSITORY.clone_url]);
    await vi.waitFor(() => expect(auditPassMock).toHaveBeenCalledOnce());
  });

  it("runs no pass when no boundary could be minted for the event's repository", async () => {
    const response = dispatchIssueEvent({ labels: ['regression-audit', 'promotion-proposal'], repository: { full_name: 'acme/elsewhere', clone_url: 'https://example.invalid/acme/elsewhere.git' } });
    await settle();

    expect(response).toEqual({ status: 'processing', issue: ISSUE });
    expect(handleIssueClosedEventMock).toHaveBeenCalledWith(ISSUE, undefined, expect.any(String), expect.any(Array));
    expect(auditPassMock).not.toHaveBeenCalled();
    expect(promotionPassMock).not.toHaveBeenCalled();
  });

  it('runs no pass when the payload names no repository', async () => {
    const response = dispatchIssueEvent({ labels: ['regression-audit', 'promotion-proposal'], repository: null });
    await settle();

    expect(response).toEqual({ status: 'processing', issue: ISSUE });
    expect(handleIssueClosedEventMock).toHaveBeenCalledWith(ISSUE, undefined, undefined, []);
    expect(auditPassMock).not.toHaveBeenCalled();
    expect(promotionPassMock).not.toHaveBeenCalled();
  });

  it("reports a pass that rejects through reportWebhookEventFailure with the event's context", async () => {
    const failure = new Error('forge down');
    auditPassMock.mockRejectedValueOnce(failure);

    dispatchIssueEvent({ labels: ['regression-audit'] });

    await vi.waitFor(() => expect(reportWebhookEventFailureMock).toHaveBeenCalledWith(expect.objectContaining({ event: 'issues', repo: 'acme/target', issueNumber: ISSUE }), failure));
  });

  it('runs no pass for a regression-audit issue that is reopened rather than closed', async () => {
    const response = dispatchIssueEvent({ action: 'reopened', labels: ['regression-audit'] });
    await settle();

    expect(response).toEqual({ status: 'ignored' });
    expect(auditPassMock).not.toHaveBeenCalled();
    expect(handleIssueClosedEventMock).not.toHaveBeenCalled();
  });
});

describe('dispatchWebhookEvent — issues.closed and the Parent PRD', () => {
  const PARENT_PRD = 1207;
  const NAMES_PARENT_PRD = `## Parent PRD\n\n#${PARENT_PRD}`;

  beforeEach(() => {
    fetchIssueMock.mockResolvedValue({ number: PARENT_PRD, state: 'OPEN', labels: ['adw:none'] });
    listIssuesMock.mockReturnValue([]);
    closeIssueMock.mockResolvedValue(true);
  });

  function expectNoTrackerCall(): void {
    expect(fetchIssueMock).not.toHaveBeenCalled();
    expect(listIssuesMock).not.toHaveBeenCalled();
    expect(closeIssueMock).not.toHaveBeenCalled();
  }

  it("closes the Parent PRD of the last open child through the tracker of the event's repository and answers processing", async () => {
    const response = dispatchIssueEvent({ body: NAMES_PARENT_PRD });

    expect(response).toEqual({ status: 'processing', issue: ISSUE });
    await vi.waitFor(() => expect(closeIssueMock).toHaveBeenCalledWith(PARENT_PRD, `Closed by ADW: #${ISSUE} was the last open Issue naming this PRD as its Parent PRD.`));
    expect(fetchIssueMock).toHaveBeenCalledWith(PARENT_PRD);
    expect(listIssuesMock).toHaveBeenCalledOnce();
  });

  it.each([
    ['no body', undefined],
    ['a null body', null],
    ['a body that names no Parent PRD', '## What to build\n\nSomething.'],
  ])('makes no tracker call for a closed issue with %s', async (_description, body) => {
    dispatchIssueEvent({ body });
    await settle();

    expectNoTrackerCall();
  });

  it("makes no tracker call when no boundary could be minted for the event's repository", async () => {
    dispatchIssueEvent({ body: NAMES_PARENT_PRD, repository: { full_name: 'acme/elsewhere', clone_url: 'https://example.invalid/acme/elsewhere.git' } });
    await settle();

    expectNoTrackerCall();
  });

  it('makes no tracker call for an issue that is reopened rather than closed', async () => {
    dispatchIssueEvent({ action: 'reopened', body: NAMES_PARENT_PRD });
    await settle();

    expectNoTrackerCall();
  });

  it.each([
    ['fetching', fetchIssueMock],
    ['listing', listIssuesMock],
    ['closing', closeIssueMock],
  ])("reports a failure while %s with the event's context, and still answers, cleans up and runs the decision pass", async (_step, trackerCall) => {
    const failure = new Error('forge down');
    trackerCall.mockImplementation(() => {
      throw failure;
    });

    const response = dispatchIssueEvent({ labels: ['regression-audit'], body: NAMES_PARENT_PRD });

    expect(response).toEqual({ status: 'processing', issue: ISSUE });
    await vi.waitFor(() => expect(reportWebhookEventFailureMock).toHaveBeenCalledWith(expect.objectContaining({ event: 'issues', repo: 'acme/target', issueNumber: ISSUE }), failure));
    await settle();
    expect(reportWebhookEventFailureMock).toHaveBeenCalledOnce();
    expect(handleIssueClosedEventMock).toHaveBeenCalled();
    expect(auditPassMock).toHaveBeenCalled();
  });
});
