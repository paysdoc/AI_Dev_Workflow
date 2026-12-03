/**
 * The owner's decision on a Regression Suite audit or a Promotion Proposal is acted on as soon as the owner closes the issue: its
 * `issues.closed` delivery starts the decision pass its label calls for. The cron's cadence passes stay the safety net for a
 * missed delivery, and the passes' own lock keeps a webhook run and a cron run from both acting.
 */

import { log, type LaunchBoundary } from '../core';
import { ADW_PROMOTION_PROPOSAL_LABEL, ADW_REGRESSION_AUDIT_LABEL } from '../core/adwLabels';
import { DecisionPassKind } from './decisionPassLock';
import { runPromotionDecisionPass } from './promotionDecisionPass';
import { runRegressionAuditDecisionPass } from './regressionAuditDecisionPass';

export type DecisionPassRunner = (boundary: LaunchBoundary) => Promise<unknown>;

interface ClosedIssuePass {
  readonly label: string;
  /** Names the pass in log lines. */
  readonly name: string;
}

const CLOSED_ISSUE_PASSES: Readonly<Record<DecisionPassKind, ClosedIssuePass>> = {
  [DecisionPassKind.Promotion]: { label: ADW_PROMOTION_PROPOSAL_LABEL, name: 'Promotion Proposal decision pass' },
  [DecisionPassKind.RegressionAudit]: { label: ADW_REGRESSION_AUDIT_LABEL, name: 'Regression Suite audit decision pass' },
};

export const DECISION_PASS_RUNNERS: Readonly<Record<DecisionPassKind, DecisionPassRunner>> = {
  [DecisionPassKind.Promotion]: (boundary) => runPromotionDecisionPass({ boundary }),
  [DecisionPassKind.RegressionAudit]: (boundary) => runRegressionAuditDecisionPass({ boundary }),
};

export interface ClosedIssueDecision {
  readonly issueNumber: number;
  readonly labelNames: readonly string[];
  readonly boundary: LaunchBoundary;
  readonly onFailure: (error: unknown) => void;
}

/** Exact names only, so closing an issue a pass filed (`regression-audit-removal`, `regression-promotion`) calls for no pass. */
export function decisionPassesOnClose(labelNames: readonly string[]): readonly DecisionPassKind[] {
  return Object.values(DecisionPassKind).filter((kind) => labelNames.includes(CLOSED_ISSUE_PASSES[kind].label));
}

/** Starts each pass the closed issue's labels call for without awaiting it, and returns the passes it started. */
export function startDecisionPassesOnClose(
  { issueNumber, labelNames, boundary, onFailure }: ClosedIssueDecision,
  runners: Readonly<Record<DecisionPassKind, DecisionPassRunner>> = DECISION_PASS_RUNNERS,
): readonly DecisionPassKind[] {
  const repository = `${boundary.repoId.owner}/${boundary.repoId.repo}`;
  const startPass = (kind: DecisionPassKind): void => {
    const { label, name } = CLOSED_ISSUE_PASSES[kind];
    log(`Issue #${issueNumber} closed with the ${label} label — running the ${name} for ${repository}`, 'info');
    // Started inside the chain, so a pass that throws as it starts reaches onFailure instead of the webhook's dispatch.
    void Promise.resolve()
      .then(() => runners[kind](boundary))
      .then(() => log(`Issue #${issueNumber} closed: the ${name} for ${repository} has finished`, 'info'))
      .catch(onFailure);
  };
  const kinds = decisionPassesOnClose(labelNames);
  kinds.forEach(startPass);
  return kinds;
}
