#!/usr/bin/env bunx tsx
/**
 * Files a one-off Regression Suite audit issue for one repository: every scenario of its Regression Suite with the boundary its
 * step code drives, the unit test that already covers it and a keep-or-remove recommendation. The owner decides the audit by
 * closing it; the cron's daily decision pass acts on that decision.
 *
 * Usage: bunx tsx adws/adwRegressionAudit.tsx [--target-repo owner/repo [--clone-url <url>]]
 * Exits 0 only when the audit was filed with every page.
 */

import { log, buildLaunchBoundary, ensureTargetRepoWorkspace, parseTargetRepoArgs } from './core';
import { runRegressionAudit, type RegressionAuditOutcome } from './triggers/regressionAuditRun';

function printUsageAndExit(unknown: readonly string[]): never {
  console.error(`Unknown argument(s): ${unknown.join(' ')}`);
  console.error('Usage: bunx tsx adws/adwRegressionAudit.tsx [--target-repo owner/repo [--clone-url <url>]]');
  console.error('');
  console.error("Files one Regression Suite audit issue for the repository; without --target-repo, for ADW's own.");
  process.exit(1);
}

function describeOutcome(outcome: RegressionAuditOutcome): string {
  if (outcome.kind === 'filed') return `Filed Regression Suite audit #${outcome.issueNumber}: ${outcome.scenarios} scenario(s) on ${outcome.pages} page(s).`;
  if (outcome.kind === 'refused') return `No Regression Suite audit filed: ${outcome.detail}.`;
  if (outcome.reason === 'incomplete') return `Regression Suite audit #${outcome.issueNumber} is missing page(s) ${outcome.missingPages.join(', ')}: close it as not planned and run the command again.`;
  return `No Regression Suite audit filed: ${outcome.detail}`;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const targetRepo = parseTargetRepoArgs(args);
  if (args.length > 0) printUsageAndExit(args);

  const boundary = buildLaunchBoundary(targetRepo);
  if (targetRepo) ensureTargetRepoWorkspace(targetRepo, () => boundary.providers.codeHost.getDefaultBranch());

  const outcome = await runRegressionAudit({ boundary });
  log(describeOutcome(outcome), outcome.kind === 'filed' ? 'success' : 'error');
  process.exit(outcome.kind === 'filed' ? 0 : 1);
}

const isDirectExecution = process.argv[1]?.includes('adwRegressionAudit');
if (isDirectExecution) {
  main().catch((error: unknown) => {
    log(`adwRegressionAudit: ${error}`, 'error');
    process.exit(1);
  });
}
