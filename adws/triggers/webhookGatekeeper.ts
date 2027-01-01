import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { log, generateAdwId, REPO_ROOT, LOGS_DIR } from '../core';
import type { LaunchBoundary } from '../core';
import type { IssueTracker, RepoIdentifier } from '@paysdoc/devplatform';
import { classifyIssueForTrigger, getWorkflowScript } from '../core/issueClassifier';
import { issueTypeToAdwLabel, ADW_NONE_LABEL, ADW_UPGRADE_LABEL, readAdwLabelNames } from '../core/adwLabels';
import type { IssueClassSlashCommand } from '../types/issueTypes';
import { AgentStateManager } from '../core/agentState';

import { isAdwRunningForIssue } from '../forge/workflowCommentsBase';
import type { IssueClassificationResult, IssueTypeClassification } from '../core/issueClassifier';
import { parseDependencies } from './issueDependencies';
import { isCronAliveForRepo } from './cronProcessGuard';
import { releaseIssueSpawnLock } from './spawnGate';
import { evaluateCandidate } from './takeoverHandler';
import type { CandidateDecision } from './takeoverHandler';
import { readAuthGate } from '../core/authGate';

/**
 * Any relative `.ts`/`.tsx` script path in `args` is resolved against REPO_ROOT
 * and spawn is given an explicit `cwd: REPO_ROOT`, so the child works correctly
 * even if the caller's process.cwd() drifts (e.g. trigger launched from a
 * subdirectory). assertCwdIsRepoRoot() at trigger startup is the primary guard;
 * this is belt-and-braces.
 *
 * Returns the child's pid, which is undefined when the spawn failed.
 */
export function spawnDetached(command: string, args: string[]): number | undefined {
  const resolvedArgs = args.map((arg) => {
    // Match orchestrator script paths like `adws/adwSdlc.tsx` or `adws/triggers/foo.ts`.
    if (/^adws\/.*\.tsx?$/.test(arg) && !path.isAbsolute(arg)) {
      return path.join(REPO_ROOT, arg);
    }
    return arg;
  });
  log(`Spawning: ${command} ${resolvedArgs.join(' ')}`);
  const child = spawn(command, resolvedArgs, {
    detached: true,
    stdio: 'inherit',
    cwd: REPO_ROOT,
  });
  child.unref();
  return child.pid;
}

export interface LabelRouting {
  precomputedClassification?: IssueClassSlashCommand;
  issueTitle?: string;
  persistInferredLabel?: boolean;
}

/** `opted_out_by_classification` means Classification answered Opt-Out and nothing was started. */
export type ClassifyAndSpawnOutcome = 'spawned' | 'opted_out_by_classification' | 'not_spawned';

/**
 * Accepts an optional pre-computed decision from the cron trigger to avoid
 * double-evaluation when the cron path has already called evaluateCandidate.
 */
export async function classifyAndSpawnWorkflow(
  issueNumber: number,
  boundary: LaunchBoundary,
  targetRepoArgs: string[],
  existingAdwId?: string,
  precomputedDecision?: CandidateDecision,
  labelRouting?: LabelRouting,
): Promise<ClassifyAndSpawnOutcome> {
  const { repoId, providers: { issueTracker } } = boundary;

  if (readAuthGate() !== null) {
    log(`Issue #${issueNumber}: auth gate set, skipping spawn`, 'warn');
    releaseIssueSpawnLock(repoId, issueNumber);
    return 'not_spawned';
  }

  // fetchLabels is fail-open ([] on error) — the same "proceed when the check cannot
  // complete" policy the legacy issueHasLabel had.
  const labels = issueTracker.fetchLabels(issueNumber);

  // adw:none wins on every spawn path, so it is read here, live, before evaluateCandidate
  // locks, kills or resets anything. Only the cron arrives holding the spawn lock (its
  // precomputed decision), and releaseIssueSpawnLock unlinks whoever owns the file.
  if (readAdwLabelNames(labels).optOut) {
    log(`Issue #${issueNumber}: opted out via adw:none, skipping spawn`);
    if (precomputedDecision) releaseIssueSpawnLock(repoId, issueNumber);
    return 'not_spawned';
  }

  // Upgrade-tracking issues (adw:upgrade) are driven solely by adwUpgrade.tsx, never by
  // normal classification. Must be intercepted BEFORE evaluateCandidate: otherwise the
  // classifier reads the #UPG issue's title, mislabels it (e.g. as a chore), and re-enters
  // the upgrade gate on the very issue that represents the upgrade — a loop/crash/runaway.
  // Routing it to adwUpgrade is also the self-heal: adwUpgrade's own per-issue lifecycle
  // lock makes re-dispatch idempotent (live → no-op, dead → resume), so no separate watchdog
  // is needed. We release the spawn lock here so adwUpgrade can acquire its lifecycle lock.
  if (labels.includes(ADW_UPGRADE_LABEL)) {
    log(`Issue #${issueNumber}: adw:upgrade tracking issue, routing to adwUpgrade`, 'success');
    spawnDetached('bunx', ['tsx', 'adws/adwUpgrade.tsx', String(issueNumber), ...targetRepoArgs]);
    releaseIssueSpawnLock(repoId, issueNumber);
    return 'spawned';
  }

  // Enforce the takeover decision before any spawn.
  const decision = precomputedDecision ?? evaluateCandidate({ issueNumber, boundary });

  if (decision.kind === 'defer_live_holder') {
    log(`Issue #${issueNumber}: live holder (pid ${decision.holderPid}) owns this issue, deferring`);
    return 'not_spawned';
  }

  if (decision.kind === 'skip_terminal') {
    log(`Issue #${issueNumber}: terminal stage "${decision.terminalStage}", skipping spawn`);
    return 'not_spawned';
  }

  if (decision.kind === 'escalate_human_gated') {
    log(`Issue #${issueNumber}: resume cap reached, escalated adwId=${decision.adwId} → human_gated (awaiting ## Retry)`, 'warn');
    return 'not_spawned';
  }

  if (decision.kind === 'take_over_adwId') {
    const { adwId, derivedStage } = decision;
    const state = AgentStateManager.readTopLevelState(adwId);
    const workflowScript = state?.orchestratorScript ?? getWorkflowScript('/feature');
    log(`Issue #${issueNumber}: taking over adwId=${adwId} derivedStage=${derivedStage}, spawning ${workflowScript}`, 'success');
    spawnDetached('bunx', ['tsx', workflowScript, String(issueNumber), adwId, ...targetRepoArgs]);
    releaseIssueSpawnLock(repoId, issueNumber);
    return 'spawned';
  }

  try {
    const fromLabel: IssueTypeClassification | undefined = labelRouting?.precomputedClassification
      ? { outcome: 'issue_type', issueType: labelRouting.precomputedClassification, success: true, issueTitle: labelRouting.issueTitle }
      : undefined;
    const classification = fromLabel ?? await classifyIssueForTrigger(issueNumber, { fetchIssue: (n) => issueTracker.fetchIssue(n) });

    // The label is written before the lock is released, so whatever looks at the issue next already sees adw:none.
    if (classification.outcome === 'opt_out') {
      log(`Issue #${issueNumber}: Classification answered Opt-Out, starting nothing`, 'success');
      persistInferredLabel(issueNumber, classification, labelRouting, issueTracker);
      releaseIssueSpawnLock(repoId, issueNumber);
      return 'opted_out_by_classification';
    }

    if (await isAdwRunningForIssue(issueNumber, issueTracker)) {
      log(`Issue #${issueNumber}: another ADW workflow started during classification, aborting spawn`);
      releaseIssueSpawnLock(repoId, issueNumber);
      return 'not_spawned';
    }

    const workflowScript = getWorkflowScript(classification.issueType);
    const adwId = existingAdwId || classification.adwId || generateAdwId(classification.issueTitle);

    log(`Issue #${issueNumber} classified as ${classification.issueType}, spawning ${workflowScript}`, 'success');
    spawnDetached('bunx', ['tsx', workflowScript, String(issueNumber), adwId, '--issue-type', classification.issueType, ...targetRepoArgs]);
    releaseIssueSpawnLock(repoId, issueNumber);
    persistInferredLabel(issueNumber, classification, labelRouting, issueTracker);
    return 'spawned';
  } catch (err) {
    releaseIssueSpawnLock(repoId, issueNumber);
    throw err;
  }
}

/** Isolated from its spawn so the write is exercisable on its own. An Opt-Out's inferred label is `adw:none`. */
export function persistInferredLabel(
  issueNumber: number,
  classification: IssueClassificationResult,
  labelRouting: LabelRouting | undefined,
  issueTracker: Pick<IssueTracker, 'applyLabel'>,
): void {
  if (!labelRouting?.persistInferredLabel || !classification.success) return;
  const label = classification.outcome === 'opt_out' ? ADW_NONE_LABEL : issueTypeToAdwLabel(classification.issueType);
  if (!label) return;
  try {
    issueTracker.applyLabel(issueNumber, label);
  } catch (labelErr) {
    log(`Issue #${issueNumber}: failed to persist inferred label "${label}": ${labelErr}`, 'warn');
  }
}

const cronSpawnedForRepo = new Set<string>();

export function ensureCronProcess(repoInfo: RepoIdentifier, targetRepoArgs: string[]): void {
  const repoKey = `${repoInfo.owner}/${repoInfo.repo}`;
  if (cronSpawnedForRepo.has(repoKey)) {
    if (isCronAliveForRepo(repoKey)) return;
    cronSpawnedForRepo.delete(repoKey);
  }

  if (isCronAliveForRepo(repoKey)) {
    cronSpawnedForRepo.add(repoKey);
    return;
  }

  cronSpawnedForRepo.add(repoKey);
  log(`Spawning cron trigger for ${repoKey}`);
  const cronLogDir = path.join(LOGS_DIR, 'agents', 'cron');
  fs.mkdirSync(cronLogDir, { recursive: true });
  const logFd = fs.openSync(path.join(cronLogDir, `${repoKey.replace('/', '_')}.log`), 'a');
  const child = spawn('bunx', ['tsx', 'adws/triggers/trigger_cron.ts', ...targetRepoArgs], {
    detached: true,
    stdio: ['ignore', logFd, logFd],
  });
  child.unref();
  fs.closeSync(logFd);
}

export async function closeAbandonedDependents(
  closedIssueNumber: number,
  tracker: Pick<IssueTracker, 'listIssues' | 'closeIssue'>,
): Promise<void> {
  try {
    const issues = tracker.listIssues({ fields: ['number', 'body'], limit: 100 });

    const dependents = issues.filter((issue) => {
      const deps = parseDependencies(issue.body || '');
      return deps.includes(closedIssueNumber);
    });

    if (dependents.length === 0) {
      log(`No issues depend on abandoned issue #${closedIssueNumber}`);
      return;
    }

    log(`Found ${dependents.length} issue(s) depending on abandoned issue #${closedIssueNumber}`);

    for (const dependent of dependents) {
      const comment = [
        '## Blocked Issue Abandoned',
        '',
        `This issue depends on #${closedIssueNumber} which was abandoned (PR closed without merge). Closing this issue as it can no longer proceed.`,
        '',
        'Reopen this issue and its parent if you want to retry.',
      ].join('\n');
      await tracker.closeIssue(dependent.number, comment);
      log(`Closed dependent issue #${dependent.number} due to abandoned parent #${closedIssueNumber}`);
    }
  } catch (error) {
    log(`Error closing dependents of abandoned issue #${closedIssueNumber}: ${error}`, 'error');
  }
}

export function logDeferral(issueNumber: number, eligibility: { reason?: string; blockingIssues?: number[] }): void {
  if (eligibility.reason === 'open_dependencies') {
    log(`Deferring issue #${issueNumber}: open dependencies [${eligibility.blockingIssues?.join(', ')}]`);
  } else {
    log(`Deferring issue #${issueNumber}: ${eligibility.reason}`);
  }
}
