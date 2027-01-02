import * as fs from 'fs';
import * as path from 'path';
import type { Issue, IssueTracker } from '@paysdoc/devplatform';
import { log, AgentStateManager } from '../core';
import { parseParentPrdReference, ParentPrdReferenceStatus, type ParentPrdReference } from '../core/parentPrdReference';
import { formatParentPrdWarningComment } from '../forge/workflowCommentsIssue';
import type { RepoIdentity } from '../types/agentTypes';

export enum ParentPrdNotDelivered {
  NoSection = 'no_section',
  NoResolvableReference = 'no_resolvable_reference',
  FetchFailed = 'fetch_failed',
  WriteFailed = 'write_failed',
}

export type ParentPrdDelivery =
  | { readonly delivered: true; readonly prdIssueNumber: number; readonly path: string }
  | { readonly delivered: false; readonly reason: ParentPrdNotDelivered; readonly detail: string };

export interface ParentPrdDeliveryInput {
  readonly issueBody: string;
  readonly repo: RepoIdentity;
  readonly issueTracker: Pick<IssueTracker, 'fetchIssue'>;
  readonly worktreePath: string;
}

export interface ParentPrdWorkflowConfig {
  readonly adwId: string;
  readonly issueNumber: number;
  readonly issue: Pick<Issue, 'body' | 'comments'>;
  readonly worktreePath: string;
  readonly orchestratorStatePath: string;
  readonly repoContext?: {
    readonly repoId: RepoIdentity;
    readonly issueTracker: Pick<IssueTracker, 'fetchIssue' | 'commentOnIssue'>;
  };
}

/** Relative to the worktree, and never a name the plan-file patterns match. */
export function parentPrdFilePath(prdIssueNumber: number): string {
  return path.join('specs', `parent-prd-${prdIssueNumber}.md`);
}

function notDelivered(reason: ParentPrdNotDelivered, detail: string): ParentPrdDelivery {
  return { delivered: false, reason, detail };
}

/** References stay in code spans, so that no forge links to another repository's issue. */
function unresolvedDetail(reference: Exclude<ParentPrdReference, { readonly status: ParentPrdReferenceStatus.Resolved }>): string {
  if (reference.status === ParentPrdReferenceStatus.OtherRepository) {
    return `the \`## Parent PRD\` section names \`${reference.reference}\`, an issue of another repository`;
  }
  return reference.status === ParentPrdReferenceStatus.EmptySection
    ? 'the `## Parent PRD` section is empty'
    : 'the `## Parent PRD` section names no issue as `#N` or `owner/repo#N`';
}

/** `null` when the tracker could not serve the issue; the cause goes to the log, never to a comment. */
async function fetchPrdBody(issueTracker: Pick<IssueTracker, 'fetchIssue'>, prdIssueNumber: number): Promise<string | null> {
  try {
    const { body } = await issueTracker.fetchIssue(prdIssueNumber);
    return body;
  } catch (error) {
    log(`Parent PRD #${prdIssueNumber} could not be fetched: ${error}`, 'warn');
    return null;
  }
}

function writePrdBody(target: string, body: string): boolean {
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, body, 'utf-8');
    return true;
  } catch (error) {
    log(`Parent PRD could not be written to ${target}: ${error}`, 'warn');
    return false;
  }
}

export async function deliverParentPrd(input: ParentPrdDeliveryInput): Promise<ParentPrdDelivery> {
  const reference = parseParentPrdReference(input.issueBody, input.repo);
  if (reference.status === ParentPrdReferenceStatus.NoSection) {
    return notDelivered(ParentPrdNotDelivered.NoSection, 'the issue has no `## Parent PRD` section');
  }
  if (reference.status !== ParentPrdReferenceStatus.Resolved) {
    return notDelivered(ParentPrdNotDelivered.NoResolvableReference, unresolvedDetail(reference));
  }

  const { issueNumber: prdIssueNumber } = reference;
  const body = await fetchPrdBody(input.issueTracker, prdIssueNumber);
  if (body === null) {
    return notDelivered(ParentPrdNotDelivered.FetchFailed, `issue \`#${prdIssueNumber}\`, named under \`## Parent PRD\`, could not be fetched`);
  }

  const filePath = parentPrdFilePath(prdIssueNumber);
  if (!writePrdBody(path.join(input.worktreePath, filePath), body)) {
    return notDelivered(ParentPrdNotDelivered.WriteFailed, `the body of issue \`#${prdIssueNumber}\` could not be written to \`${filePath}\``);
  }
  return { delivered: true, prdIssueNumber, path: filePath };
}

function record(config: ParentPrdWorkflowConfig, message: string, level: 'info' | 'warn'): void {
  log(message, level);
  AgentStateManager.appendLog(config.orchestratorStatePath, message);
}

/** A comment that cannot be posted never stops the workflow. */
function postWarning(issueTracker: Pick<IssueTracker, 'commentOnIssue'>, config: ParentPrdWorkflowConfig, detail: string): void {
  const warning = formatParentPrdWarningComment(config.adwId, detail);
  // An earlier run of this workflow may have left the same warning on the issue before it was paused or taken over.
  if (config.issue.comments.some((comment) => comment.body === warning)) return;

  try {
    issueTracker.commentOnIssue(config.issueNumber, warning);
  } catch (error) {
    log(`Failed to post the Parent PRD warning on issue #${config.issueNumber}: ${error}`, 'error');
  }
}

async function deliverAndReport(config: ParentPrdWorkflowConfig): Promise<string | undefined> {
  const { repoContext } = config;
  if (!repoContext) return undefined;

  const delivery = await deliverParentPrd({
    issueBody: config.issue.body,
    repo: repoContext.repoId,
    issueTracker: repoContext.issueTracker,
    worktreePath: config.worktreePath,
  });
  if (delivery.delivered) {
    record(config, `Parent PRD #${delivery.prdIssueNumber} delivered to ${delivery.path}`, 'info');
    return delivery.path;
  }
  if (delivery.reason === ParentPrdNotDelivered.NoSection) return undefined;

  record(config, `Parent PRD not delivered: ${delivery.detail}`, 'warn');
  postWarning(repoContext.issueTracker, config, delivery.detail);
  return undefined;
}

const deliveries = new WeakMap<ParentPrdWorkflowConfig, Promise<string | undefined>>();

/**
 * The delivered file's path, relative to the worktree, or `undefined` when nothing was delivered. The plan and scenario phases run
 * side by side on one config, and a rate-limit wait re-runs both, so the first delivery, its warning included, answers every later call.
 */
export function deliverParentPrdForWorkflow(config: ParentPrdWorkflowConfig): Promise<string | undefined> {
  const started = deliveries.get(config);
  if (started) return started;

  const delivery = deliverAndReport(config);
  deliveries.set(config, delivery);
  return delivery;
}
