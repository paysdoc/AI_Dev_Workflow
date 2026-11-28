/**
 * The Regression Suite audit command's defaults, each bound to the launch boundary passed in and read only when called: the audit
 * listing, a checkout of the default branch on the dedicated audit branch, the Regression Suite's feature files, the audit agent
 * run in that checkout once per batch, the filing, the page comments and their read-back, and the cleanup. Nothing is ever
 * committed or pushed from the checkout; it only gives the agent the repository to read.
 */

import { generateAdwId, ensureLogsDirectory, type LaunchBoundary, type LogLevel } from '../core';
import { isSelfHostLaunch } from '../core/selfHostLaunch';
import { runRegressionAuditAgent } from '../agents/regressionAuditAgent';
import { copyClaudeAssetsToWorktree } from '../phases/worktreeSetup';
import type { FeatureFileSource } from '../proof/featureScenarioIndex';
import type { ProposalIssueRef } from '../promotion/proposalPassDecision';
import type { AuditScenarioKey, RegressionAuditSpec, ScenarioAudit } from '../promotion/regressionAudit';
import { readRegressionScenarioFiles } from '../promotion/regressionScenarioFiles';
import type { ProposalCheckout } from './promotionProposalDefaults';
import { fileLabelledIssue, listRegressionAudits } from './regressionAuditIssues';

export const REGRESSION_AUDIT_CHECKOUT_BRANCH = 'chore/regression-audit';

const LABEL = 'regressionAudit';
const UNLABELLED_COMMENT = 'ADW could not label this Regression Suite audit, so it was closed to keep the pipeline away from it; run the audit command again.';

type Logger = (msg: string, level?: LogLevel) => void;

export interface RegressionAuditRunDefaultDeps {
  /** Every Regression Suite audit of the repository, open or closed; throws when the forge cannot list them. */
  listAudits: () => readonly ProposalIssueRef[];
  /** Null, logged, when no checkout could be made. */
  prepareCheckout: () => ProposalCheckout | null;
  readRegressionFeatures: (checkout: ProposalCheckout) => readonly FeatureFileSource[];
  /** One audit per scenario of the batch, in batch order; throws when the agent fails. */
  analyse: (batch: readonly AuditScenarioKey[], checkout: ProposalCheckout, batchNumber: number) => Promise<readonly ScenarioAudit[]>;
  /** Files the first page as the description and labels it in the order of `spec.labels`; throws, after closing it, when a label cannot be applied. */
  fileAudit: (spec: RegressionAuditSpec) => Promise<number>;
  postComment: (issueNumber: number, text: string) => void;
  /** The bodies of the issue's comments. */
  readComments: (issueNumber: number) => readonly string[];
  /** Never throws. */
  cleanupCheckout: (checkout: ProposalCheckout) => void;
}

function removeCheckout(boundary: LaunchBoundary): void {
  boundary.gitContext.removeWorktree(REGRESSION_AUDIT_CHECKOUT_BRANCH);
}

function removeStaleCheckout(boundary: LaunchBoundary): void {
  try {
    removeCheckout(boundary);
  } catch {
    // Nothing left by an earlier run is the usual case.
  }
}

/** ADW's `.claude` commands are copied in, so `/audit_regression_suite` is there in a target repository's checkout too. */
function prepareCheckout(boundary: LaunchBoundary, log: Logger): ProposalCheckout | null {
  try {
    const defaultBranch = boundary.providers.codeHost.getDefaultBranch();
    removeStaleCheckout(boundary);
    const worktreePath = boundary.gitContext.createWorktreeForNewBranch(REGRESSION_AUDIT_CHECKOUT_BRANCH, defaultBranch);
    copyClaudeAssetsToWorktree(worktreePath, boundary.gitContext);
    return { worktreePath, defaultBranch };
  } catch (error) {
    log(`${LABEL}: could not check out the default branch (${error}) — no Regression Suite audit filed`, 'warn');
    return null;
  }
}

/** The audit only reads the checkout, so the agent gets no credential: no subprocess environment is passed. */
async function analyse(boundary: LaunchBoundary, log: Logger, adwId: string, batch: readonly AuditScenarioKey[], checkout: ProposalCheckout, batchNumber: number): Promise<readonly ScenarioAudit[]> {
  const result = await runRegressionAuditAgent(batch, {
    logsDir: ensureLogsDirectory(adwId),
    cwd: checkout.worktreePath,
    outputFileName: `regression-audit-agent-${batchNumber}.jsonl`,
    phaseName: 'regressionAudit',
    launchContext: { selfHost: isSelfHostLaunch(boundary.gitContext), adwId, gitContext: boundary.gitContext },
  });
  log(`${LABEL}: the audit of batch ${batchNumber} cost $${(result.totalCostUsd ?? 0).toFixed(4)}`, 'info');
  if (!result.success) throw new Error(`the audit of batch ${batchNumber} failed: ${result.output}`);
  return result.audits;
}

function cleanupCheckout(boundary: LaunchBoundary, log: Logger): void {
  try {
    removeCheckout(boundary);
  } catch (error) {
    log(`${LABEL}: could not remove the checkout of ${REGRESSION_AUDIT_CHECKOUT_BRANCH}: ${error}`, 'warn');
  }
}

/** One adwId, and one logs directory, for the whole run: every batch logs beside the others. */
export function makeRegressionAuditRunDefaults(boundary: LaunchBoundary, log: Logger): RegressionAuditRunDefaultDeps {
  const adwId = generateAdwId('regression-audit');
  const issueTracker = () => boundary.providers.issueTracker;
  return {
    listAudits: () => listRegressionAudits(issueTracker()),
    prepareCheckout: () => prepareCheckout(boundary, log),
    readRegressionFeatures: (checkout) => readRegressionScenarioFiles(checkout.worktreePath),
    analyse: (batch, checkout, batchNumber) => analyse(boundary, log, adwId, batch, checkout, batchNumber),
    fileAudit: (spec) => fileLabelledIssue(issueTracker(), { title: spec.title, body: spec.pages[0], labels: spec.labels }, UNLABELLED_COMMENT, log, LABEL),
    postComment: (issueNumber, text) => issueTracker().commentOnIssue(issueNumber, text),
    readComments: (issueNumber) => issueTracker().fetchComments(issueNumber).map((comment) => comment.body),
    cleanupCheckout: () => cleanupCheckout(boundary, log),
  };
}
