/**
 * The Regression Suite audit of one repository, which the owner starts by hand. While no audit is open, it has the audit agent
 * judge every scenario of the Regression Suite, batch by batch, in a checkout of the default branch it never commits to, and files
 * the result as one audit issue the owner decides; a suite too large for one description continues on page comments. It removes
 * the checkout on every exit path after it is made.
 *
 * Identity comes entirely from the caller's launch boundary (`deps.boundary`); this module resolves none of its own.
 */

import { log as coreLog, type LaunchBoundary, type LogLevel } from '../core';
import { openAuditOf } from '../promotion/promotionDecider';
import type { ProposalIssueRef } from '../promotion/proposalPassDecision';
import { buildRegressionAudit, missingAuditPages, regressionAuditScenarios, type AuditScenarioKey, type ScenarioAudit } from '../promotion/regressionAudit';
import type { ProposalCheckout } from './promotionProposalDefaults';
import { makeRegressionAuditRunDefaults, type RegressionAuditRunDefaultDeps } from './regressionAuditRunDefaults';

/** Keeps each agent run small enough to trace every scenario's step code. */
export const MAX_AUDIT_BATCH_SCENARIOS = 15;

type Logger = (msg: string, level?: LogLevel) => void;

export type RegressionAuditRunDeps = {
  boundary: LaunchBoundary;
  now?: Date;
  log?: Logger;
} & Partial<RegressionAuditRunDefaultDeps>;

export type RegressionAuditRefusal = 'listing_failed' | 'audit_open' | 'no_checkout' | 'unreadable_feature' | 'no_scenarios';

export type RegressionAuditOutcome =
  | { readonly kind: 'filed'; readonly issueNumber: number; readonly scenarios: number; readonly pages: number }
  | { readonly kind: 'refused'; readonly reason: RegressionAuditRefusal; readonly detail: string }
  | { readonly kind: 'failed'; readonly reason: 'error'; readonly detail: string }
  | { readonly kind: 'failed'; readonly reason: 'incomplete'; readonly issueNumber: number; readonly missingPages: readonly number[] };

interface RunContext {
  readonly deps: RegressionAuditRunDefaultDeps;
  readonly now: Date;
  readonly log: Logger;
}

const LABEL = 'regressionAudit';

function refused(reason: RegressionAuditRefusal, detail: string, log: Logger): RegressionAuditOutcome {
  log(`${LABEL}: ${detail} — not filing an audit`, 'warn');
  return { kind: 'refused', reason, detail };
}

function resolvedDeps(deps: RegressionAuditRunDeps, log: Logger): RegressionAuditRunDefaultDeps {
  const defaults = makeRegressionAuditRunDefaults(deps.boundary, log);
  return {
    listAudits: deps.listAudits ?? defaults.listAudits,
    prepareCheckout: deps.prepareCheckout ?? defaults.prepareCheckout,
    readRegressionFeatures: deps.readRegressionFeatures ?? defaults.readRegressionFeatures,
    analyse: deps.analyse ?? defaults.analyse,
    fileAudit: deps.fileAudit ?? defaults.fileAudit,
    postComment: deps.postComment ?? defaults.postComment,
    readComments: deps.readComments ?? defaults.readComments,
    cleanupCheckout: deps.cleanupCheckout ?? defaults.cleanupCheckout,
  };
}

function listedAudits({ deps, log }: RunContext): readonly ProposalIssueRef[] | null {
  try {
    return deps.listAudits();
  } catch (error) {
    log(`${LABEL}: could not list the Regression Suite audits (${error})`, 'warn');
    return null;
  }
}

function batchesOf(scenarios: readonly AuditScenarioKey[]): readonly (readonly AuditScenarioKey[])[] {
  return Array.from({ length: Math.ceil(scenarios.length / MAX_AUDIT_BATCH_SCENARIOS) }, (_, index) =>
    scenarios.slice(index * MAX_AUDIT_BATCH_SCENARIOS, (index + 1) * MAX_AUDIT_BATCH_SCENARIOS),
  );
}

/** One batch at a time, in inventory order: every batch's agent works in the same checkout. */
async function auditedInBatches(scenarios: readonly AuditScenarioKey[], checkout: ProposalCheckout, { deps }: RunContext): Promise<readonly ScenarioAudit[]> {
  const audits: ScenarioAudit[] = [];
  for (const [index, batch] of batchesOf(scenarios).entries()) audits.push(...(await deps.analyse(batch, checkout, index + 1)));
  return audits;
}

/** The forge's comment call swallows its own failure, so a page counts only once it is read back. */
async function fileAudit(audits: readonly ScenarioAudit[], { deps, now, log }: RunContext): Promise<RegressionAuditOutcome> {
  const spec = buildRegressionAudit(audits, now);
  const { pages } = spec;
  const issueNumber = await deps.fileAudit(spec);
  pages.slice(1).forEach((page) => deps.postComment(issueNumber, page));
  const missingPages = pages.length === 1 ? [] : missingAuditPages(pages.length, deps.readComments(issueNumber));
  if (missingPages.length > 0) {
    log(
      `${LABEL}: Regression Suite audit #${issueNumber} lists only part of the suite: page(s) ${missingPages.join(', ')} could not be read back; close it as not planned and run the command again`,
      'error',
    );
    return { kind: 'failed', reason: 'incomplete', issueNumber, missingPages };
  }
  log(`${LABEL}: filed Regression Suite audit #${issueNumber} with ${audits.length} scenario(s) on ${pages.length} page(s)`, 'success');
  return { kind: 'filed', issueNumber, scenarios: audits.length, pages: pages.length };
}

async function auditFrom(checkout: ProposalCheckout, context: RunContext): Promise<RegressionAuditOutcome> {
  const { scenarios, unparsed } = regressionAuditScenarios(context.deps.readRegressionFeatures(checkout));
  if (unparsed.length > 0) return refused('unreadable_feature', `the Gherkin parser rejects ${unparsed.join(', ')}`, context.log);
  if (scenarios.length === 0) return refused('no_scenarios', 'the Regression Suite holds no scenario', context.log);

  const audits = await auditedInBatches(scenarios, checkout, context);
  return fileAudit(audits, context);
}

async function auditWhenNoneIsOpen(context: RunContext): Promise<RegressionAuditOutcome> {
  const audits = listedAudits(context);
  if (audits === null) return refused('listing_failed', 'the Regression Suite audits could not be listed', context.log);
  const open = openAuditOf(audits);
  if (open !== null) {
    context.log(`${LABEL}: Regression Suite audit #${open} is still open — not filing another`, 'info');
    return { kind: 'refused', reason: 'audit_open', detail: `Regression Suite audit #${open} is still open` };
  }

  const checkout = context.deps.prepareCheckout();
  if (checkout === null) return refused('no_checkout', 'no checkout of the default branch could be made', context.log);
  try {
    return await auditFrom(checkout, context);
  } finally {
    context.deps.cleanupCheckout(checkout);
  }
}

/** Never throws: a forge, checkout, agent or filing failure ends the run with nothing, or only a reported part, filed. */
export async function runRegressionAudit(runDeps: RegressionAuditRunDeps): Promise<RegressionAuditOutcome> {
  const log = runDeps.log ?? coreLog;
  try {
    return await auditWhenNoneIsOpen({ deps: resolvedDeps(runDeps, log), now: runDeps.now ?? new Date(), log });
  } catch (error) {
    log(`${LABEL}: no Regression Suite audit filed: ${error}`, 'error');
    return { kind: 'failed', reason: 'error', detail: String(error) };
  }
}
