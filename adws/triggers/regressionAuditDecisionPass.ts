/**
 * The Regression Suite audit decision pass of one repository. It acts once on each audit the owner closed: for one closed as
 * completed with scenarios unticked it files one removal chore, and on every decided audit it leaves the decision record that
 * keeps it from being acted on again, also after a cron restart. It never closes, comments on or otherwise touches an open audit,
 * so an audit never expires. A failure on one audit leaves it without a record, so the next pass acts on it again; the filing is
 * idempotent for that retry. One run per repository at a time, across the webhook and the cron, so a run that waited for another
 * finds the decision that run recorded.
 *
 * Identity comes entirely from the caller's launch boundary (`deps.boundary`); this module resolves none of its own.
 */

import { log as coreLog, type LaunchBoundary, type LogLevel } from '../core';
import { AuditUnchangedReason, auditActions, type AuditAction, type AuditDecision, type DecisionProposalRef } from '../promotion/promotionDecider';
import { buildAuditDecisionComment } from '../promotion/proposalDecisionRecord';
import type { AuditScenarioKey } from '../promotion/regressionAudit';
import { auditRemovalIssueFor, buildAuditRemovalIssue } from '../promotion/regressionAuditRemoval';
import { makeRegressionAuditDecisionDefaults, type RegressionAuditDecisionDefaultDeps } from './regressionAuditDecisionDefaults';

type Logger = (msg: string, level?: LogLevel) => void;

export type RegressionAuditDecisionPassDeps = {
  boundary: LaunchBoundary;
  log?: Logger;
} & Partial<RegressionAuditDecisionDefaultDeps>;

export type AuditDecisionOutcome =
  | { readonly kind: 'removal_filed'; readonly audit: number; readonly removalIssue: number; readonly kept: readonly AuditScenarioKey[]; readonly removed: readonly AuditScenarioKey[] }
  | { readonly kind: 'unchanged'; readonly audit: number; readonly reason: AuditUnchangedReason }
  | { readonly kind: 'failed'; readonly audit: number; readonly detail: string };

export type RegressionAuditDecisionPassOutcome =
  | { readonly kind: 'skipped'; readonly reason: 'listing_failed' | 'nothing_to_decide' | 'pass_in_flight' }
  | { readonly kind: 'acted'; readonly outcomes: readonly AuditDecisionOutcome[] };

type Removal = Extract<AuditDecision, { kind: 'remove' }>;
type Unchanged = Extract<AuditDecision, { kind: 'unchanged' }>;

interface PassContext {
  readonly deps: RegressionAuditDecisionDefaultDeps;
  readonly log: Logger;
}

const LABEL = 'regressionAuditDecisionPass';
const NOT_RECORDED = 'the decision record could not be confirmed; the next pass acts on the audit again';

const UNCHANGED_LINES: Readonly<Record<AuditUnchangedReason, (audit: number, kept: number) => string>> = {
  [AuditUnchangedReason.NotPlanned]: (audit) => `${LABEL}: Regression Suite audit #${audit} was closed as not planned — changed nothing`,
  [AuditUnchangedReason.NothingUnticked]: (audit, kept) => `${LABEL}: Regression Suite audit #${audit} was closed as completed with nothing unticked — keeps all ${kept} scenario(s)`,
};

function failed(audit: number, detail: string): AuditDecisionOutcome {
  return { kind: 'failed', audit, detail };
}

function resolvedDeps(deps: RegressionAuditDecisionPassDeps, log: Logger): RegressionAuditDecisionDefaultDeps {
  const defaults = makeRegressionAuditDecisionDefaults(deps.boundary, log);
  return {
    listAudits: deps.listAudits ?? defaults.listAudits,
    listRemovalIssues: deps.listRemovalIssues ?? defaults.listRemovalIssues,
    fileRemovalIssue: deps.fileRemovalIssue ?? defaults.fileRemovalIssue,
    recordDecision: deps.recordDecision ?? defaults.recordDecision,
    lockPass: deps.lockPass ?? defaults.lockPass,
    unlockPass: deps.unlockPass ?? defaults.unlockPass,
  };
}

function listedAudits({ deps, log }: PassContext): readonly DecisionProposalRef[] | null {
  try {
    return deps.listAudits();
  } catch (error) {
    log(`${LABEL}: could not list the Regression Suite audits (${error}) — acting on none this cycle`, 'warn');
    return null;
  }
}

/** The lookup by marker line keeps a retry after a crash from filing a second removal issue. */
async function removalIssueOf(auditNumber: number, removed: readonly AuditScenarioKey[], { deps, log }: PassContext): Promise<number> {
  const filed = auditRemovalIssueFor(auditNumber, deps.listRemovalIssues());
  if (filed !== null) {
    log(`${LABEL}: audit removal issue #${filed.number} of Regression Suite audit #${auditNumber} is already filed`, 'info');
    return filed.number;
  }
  const issueNumber = await deps.fileRemovalIssue(buildAuditRemovalIssue({ auditNumber, removed }));
  log(`${LABEL}: filed audit removal issue #${issueNumber} for Regression Suite audit #${auditNumber} with ${removed.length} scenario(s)`, 'success');
  return issueNumber;
}

async function remove(auditNumber: number, { kept, removed }: Removal, context: PassContext): Promise<AuditDecisionOutcome> {
  const removalIssue = await removalIssueOf(auditNumber, removed, context);
  if (!context.deps.recordDecision(auditNumber, buildAuditDecisionComment({ kind: 'removal_filed', removalIssue, kept, removed }))) return failed(auditNumber, NOT_RECORDED);
  return { kind: 'removal_filed', audit: auditNumber, removalIssue, kept, removed };
}

function leaveUnchanged(auditNumber: number, { reason, kept }: Unchanged, { deps, log }: PassContext): AuditDecisionOutcome {
  if (!deps.recordDecision(auditNumber, buildAuditDecisionComment({ kind: 'unchanged', reason, kept }))) return failed(auditNumber, NOT_RECORDED);
  log(UNCHANGED_LINES[reason](auditNumber, kept.length), 'info');
  return { kind: 'unchanged', audit: auditNumber, reason };
}

async function act({ audit, decision }: AuditAction, context: PassContext): Promise<AuditDecisionOutcome> {
  try {
    return decision.kind === 'remove' ? await remove(audit.number, decision, context) : leaveUnchanged(audit.number, decision, context);
  } catch (error) {
    context.log(`${LABEL}: could not act on Regression Suite audit #${audit.number}: ${error}`, 'error');
    return failed(audit.number, String(error));
  }
}

async function actOnDecidedAudits(context: PassContext): Promise<RegressionAuditDecisionPassOutcome> {
  const audits = listedAudits(context);
  if (audits === null) return { kind: 'skipped', reason: 'listing_failed' };

  const actions = auditActions(audits);
  if (actions.length === 0) {
    context.log(`${LABEL}: no Regression Suite audit awaits a decision`, 'info');
    return { kind: 'skipped', reason: 'nothing_to_decide' };
  }

  // One at a time, so the removal-issue lookup of each audit sees the issues filed for the audits before it.
  const outcomes: AuditDecisionOutcome[] = [];
  for (const action of actions) outcomes.push(await act(action, context));
  return { kind: 'acted', outcomes };
}

/** A lock that cannot be taken counts as one another run holds, so the pass still never throws. */
async function lockedPass({ deps, log }: PassContext): Promise<boolean> {
  try {
    return await deps.lockPass();
  } catch (error) {
    log(`${LABEL}: could not take the lock on the pass: ${error}`, 'error');
    return false;
  }
}

/** Never throws: a failure on one audit is reported in its outcome, and the next audit is still acted on. */
export async function runRegressionAuditDecisionPass(passDeps: RegressionAuditDecisionPassDeps): Promise<RegressionAuditDecisionPassOutcome> {
  const log = passDeps.log ?? coreLog;
  const context: PassContext = { deps: resolvedDeps(passDeps, log), log };

  if (!(await lockedPass(context))) {
    log(`${LABEL}: another Regression Suite audit decision pass of this repository is still running — acting on none this time`, 'warn');
    return { kind: 'skipped', reason: 'pass_in_flight' };
  }
  try {
    return await actOnDecidedAudits(context);
  } finally {
    context.deps.unlockPass();
  }
}
