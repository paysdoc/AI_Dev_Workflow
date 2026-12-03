/**
 * The Regression Suite audit decision pass's defaults, each bound to the launch boundary passed in and read only when called: the
 * audit and removal-issue listings, the filing of the removal issue, the decision record and the repository's lock on the pass.
 * The pass works on the forge only: it makes no checkout and no commit.
 */

import type { LaunchBoundary, LogLevel } from '../core';
import type { DecisionProposalRef } from '../promotion/promotionDecider';
import type { ImplementationIssueRef } from '../promotion/promotionImplementationIssue';
import type { ProposalIssueSpec } from '../promotion/proposalBody';
import { readDecisionRecord } from '../promotion/proposalDecisionRecord';
import { DecisionPassKind, acquireDecisionPassLock, releaseDecisionPassLock } from './decisionPassLock';
import { fileLabelledIssue, listAuditRemovalIssues, listRegressionAudits } from './regressionAuditIssues';

const LABEL = 'regressionAuditDecisionPass';
const UNLABELLED_COMMENT = 'ADW could not label this audit removal issue, so it was closed to keep the pipeline away from it; the next pass files a new one.';

type Logger = (msg: string, level?: LogLevel) => void;

export interface RegressionAuditDecisionDefaultDeps {
  /** Every Regression Suite audit, open or closed, with its comments and close reason; throws when the forge cannot list them. */
  listAudits: () => readonly DecisionProposalRef[];
  /** Every audit removal issue, open or closed; throws when the forge cannot list them. */
  listRemovalIssues: () => readonly ImplementationIssueRef[];
  /** Labels the issue in the order of `spec.labels`; throws, after closing the issue, when a label cannot be applied. */
  fileRemovalIssue: (spec: ProposalIssueSpec) => Promise<number>;
  /** True only once a decision record can be read back from the audit's comments. */
  recordDecision: (auditNumber: number, comment: string) => boolean;
  /** True once this run holds the repository's lock on the pass; false, logged, when another run held it for the whole wait. */
  lockPass: () => Promise<boolean>;
  /** Never throws. */
  unlockPass: () => void;
}

/** The port's comment call swallows its own failure, so the record counts only once it is read back. */
function recordDecision(boundary: LaunchBoundary, log: Logger, auditNumber: number, comment: string): boolean {
  const { issueTracker } = boundary.providers;
  issueTracker.commentOnIssue(auditNumber, comment);
  try {
    return issueTracker.fetchComments(auditNumber).some((posted) => readDecisionRecord([posted.body]) !== null);
  } catch (error) {
    log(`${LABEL}: could not read back the comments of Regression Suite audit #${auditNumber}: ${error}`, 'warn');
    return false;
  }
}

export function makeRegressionAuditDecisionDefaults(boundary: LaunchBoundary, log: Logger): RegressionAuditDecisionDefaultDeps {
  return {
    listAudits: () => listRegressionAudits(boundary.providers.issueTracker),
    listRemovalIssues: () => listAuditRemovalIssues(boundary.providers.issueTracker),
    fileRemovalIssue: (spec) => fileLabelledIssue(boundary.providers.issueTracker, spec, UNLABELLED_COMMENT, log, LABEL),
    recordDecision: (auditNumber, comment) => recordDecision(boundary, log, auditNumber, comment),
    lockPass: () => acquireDecisionPassLock(boundary.repoId, DecisionPassKind.RegressionAudit),
    unlockPass: () => releaseDecisionPassLock(boundary.repoId, DecisionPassKind.RegressionAudit),
  };
}
