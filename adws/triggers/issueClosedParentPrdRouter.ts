/**
 * A PRD Issue is done once the last open Issue sliced from it closes, so the `issues.closed` delivery of that last Issue closes the
 * PRD Issue too. Only the `adw:none` label tells a PRD Issue from an ordinary Issue that a mistyped reference names, so an Issue
 * without it is left alone.
 */

import type { Issue, IssueListEntry } from '@paysdoc/devplatform';
import { log, type LaunchBoundary, type LogLevel } from '../core';
import { ADW_NONE_LABEL, readAdwLabels } from '../core/adwLabels';
import { parseParentPrdReference, ParentPrdReferenceStatus } from '../core/parentPrdReference';
import type { RepoIdentity } from '../types/agentTypes';

/** The dependency unblock's limit: past it, a PRD Issue may be closed while an unlisted child is still open. */
const OPEN_ISSUE_LIMIT = 100;
const OPEN_STATE = 'OPEN';

type ListedIssue = Pick<IssueListEntry, 'number' | 'body'>;
type ParentPrdIssue = Pick<Issue, 'number' | 'state' | 'labels'>;

export interface ParentPrdCloseFacts {
  readonly closedIssueNumber: number;
  readonly parentPrd: ParentPrdIssue;
  readonly openIssues: readonly ListedIssue[];
  readonly repo: RepoIdentity;
}

export type ParentPrdDecision =
  | { readonly close: true }
  | { readonly close: false; readonly reason: string };

function parentPrdNumberOf(issueBody: string, repo: RepoIdentity): number | null {
  const reference = parseParentPrdReference(issueBody, repo);
  return reference.status === ParentPrdReferenceStatus.Resolved ? reference.issueNumber : null;
}

function isOpenPrdIssue(issue: ParentPrdIssue): boolean {
  return issue.state.toUpperCase() === OPEN_STATE && readAdwLabels(issue).optOut;
}

/** Pure. The closed Issue never counts as an open child: a listing made right after the close can still hold it. */
export function decideParentPrdClose({ closedIssueNumber, parentPrd, openIssues, repo }: ParentPrdCloseFacts): ParentPrdDecision {
  if (!isOpenPrdIssue(parentPrd)) return { close: false, reason: `it is not an open issue labelled ${ADW_NONE_LABEL}` };

  const openChildren = openIssues
    .filter((issue) => issue.number !== closedIssueNumber && parentPrdNumberOf(issue.body ?? '', repo) === parentPrd.number)
    .map((issue) => `#${issue.number}`);
  return openChildren.length === 0 ? { close: true } : { close: false, reason: `still named by open issue(s) ${openChildren.join(', ')}` };
}

export interface ClosedIssue {
  readonly number: number;
  readonly body: string;
}

export interface ParentPrdCloseDeps {
  fetchIssue: (issueNumber: number) => Promise<ParentPrdIssue>;
  listOpenIssues: () => readonly ListedIssue[];
  closeIssue: (issueNumber: number, comment: string) => Promise<boolean>;
  logger: (message: string, level?: LogLevel) => void;
}

function parentPrdCloseComment(closedIssueNumber: number): string {
  return `Closed by ADW: #${closedIssueNumber} was the last open Issue naming this PRD as its Parent PRD.`;
}

/** Nothing reads `boundary.providers` until a call is made: they are minted on first access, and a mint can throw. */
export function buildDefaultParentPrdCloseDeps(boundary: LaunchBoundary): ParentPrdCloseDeps {
  return {
    fetchIssue: (issueNumber) => boundary.providers.issueTracker.fetchIssue(issueNumber),
    listOpenIssues: () => boundary.providers.issueTracker.listIssues({ fields: ['number', 'body'], limit: OPEN_ISSUE_LIMIT }),
    closeIssue: (issueNumber, comment) => boundary.providers.issueTracker.closeIssue(issueNumber, comment),
    logger: log,
  };
}

export async function handleIssueClosedParentPrd(
  closedIssue: ClosedIssue,
  boundary: LaunchBoundary,
  deps: ParentPrdCloseDeps = buildDefaultParentPrdCloseDeps(boundary),
): Promise<void> {
  const parentPrdNumber = parentPrdNumberOf(closedIssue.body, boundary.repoId);
  if (parentPrdNumber === null) return;

  const parentPrd = await deps.fetchIssue(parentPrdNumber);
  // An Issue ADW may not close needs no listing.
  const openIssues = isOpenPrdIssue(parentPrd) ? deps.listOpenIssues() : [];
  const decision = decideParentPrdClose({ closedIssueNumber: closedIssue.number, parentPrd, openIssues, repo: boundary.repoId });
  const subject = `Issue #${closedIssue.number} closed: Parent PRD #${parentPrd.number}`;
  if (!decision.close) {
    deps.logger(`${subject} left as it is: ${decision.reason}`);
    return;
  }

  // The port answers false both for an Issue closed in the meantime and for a close that failed, and logs which.
  const closed = await deps.closeIssue(parentPrd.number, parentPrdCloseComment(closedIssue.number));
  if (closed) deps.logger(`${subject} closed, no other open issue names it`, 'success');
  else deps.logger(`${subject} not closed: it was closed in the meantime, or the close failed`, 'warn');
}

export interface ParentPrdPassStart {
  readonly issueNumber: number;
  readonly issueBody: string;
  readonly boundary: LaunchBoundary;
  readonly onFailure: (error: unknown) => void;
}

/** Starts the pass without awaiting it. */
export function startParentPrdPassOnClose({ issueNumber, issueBody, boundary, onFailure }: ParentPrdPassStart, deps?: ParentPrdCloseDeps): void {
  // The pass's forge calls are synchronous, so it starts inside the chain: the webhook answers first, and a throw reaches onFailure.
  void Promise.resolve()
    .then(() => handleIssueClosedParentPrd({ number: issueNumber, body: issueBody }, boundary, deps))
    .catch(onFailure);
}
