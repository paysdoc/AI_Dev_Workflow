/**
 * The Regression Suite audits and their removal issues as the forge lists them, through the listings the Promotion Proposals use,
 * and the filing of an issue whose labels must all land before anything may pick it up.
 */

import type { IssueTracker } from '@paysdoc/devplatform';
import type { LogLevel } from '../core';
import { ADW_REGRESSION_AUDIT_LABEL, ADW_REGRESSION_AUDIT_REMOVAL_LABEL } from '../core/adwLabels';
import type { DecisionProposalRef } from '../promotion/promotionDecider';
import type { ImplementationIssueRef } from '../promotion/promotionImplementationIssue';
import type { ProposalIssueSpec } from '../promotion/proposalBody';
import { listDecisionIssues, listLabelledIssues } from './promotionProposalIssues';

type Logger = (msg: string, level?: LogLevel) => void;
type IssueLister = Pick<IssueTracker, 'listIssues'>;
type IssueFiler = Pick<IssueTracker, 'createIssue' | 'applyLabel' | 'closeIssue'>;

/** Every Regression Suite audit, open or closed, with its comments and close reason. Throws when the forge cannot list. */
export function listRegressionAudits(issueTracker: IssueLister): readonly DecisionProposalRef[] {
  return listDecisionIssues(issueTracker, ADW_REGRESSION_AUDIT_LABEL);
}

/** Every audit removal issue, open or closed. Throws when the forge cannot list. */
export function listAuditRemovalIssues(issueTracker: IssueLister): readonly ImplementationIssueRef[] {
  return listLabelledIssues(issueTracker, ADW_REGRESSION_AUDIT_REMOVAL_LABEL, 'all');
}

async function closeUnlabelledIssue(issueTracker: IssueFiler, issueNumber: number, comment: string, log: Logger, logLabel: string): Promise<void> {
  try {
    await issueTracker.closeIssue(issueNumber, comment);
  } catch (error) {
    log(`${logLabel}: could not close the unlabelled issue #${issueNumber}: ${error}`, 'error');
  }
}

/**
 * Creates the issue and applies its labels in the order of `spec.labels`. When a label cannot be applied the issue is closed
 * with `unlabelledComment`, so no half-labelled issue stays open for the pipeline to pick up, and the label error is rethrown.
 */
export async function fileLabelledIssue(
  issueTracker: IssueFiler,
  spec: ProposalIssueSpec,
  unlabelledComment: string,
  log: Logger,
  logLabel: string,
): Promise<number> {
  const issueNumber = issueTracker.createIssue(spec.title, spec.body);
  try {
    spec.labels.forEach((label) => issueTracker.applyLabel(issueNumber, label));
  } catch (error) {
    await closeUnlabelledIssue(issueTracker, issueNumber, unlabelledComment, log, logLabel);
    throw error;
  }
  return issueNumber;
}
