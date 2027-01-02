/**
 * Extracted from trigger_cron.ts so the logic is testable without triggering
 * the cron's module-level side effects (setInterval, process guard).
 */

import { resolveIssueWorkflowStage } from './cronStageResolver';
import { classifyStageString } from '../core/stageClassifier';
import { readAdwLabelNames } from '../core/adwLabels';
import { decideSerialization, parseRelevantFilesSection } from './regionOverlap';
import type { StageResolution } from './cronStageResolver';
import type { LabelRecoveryResult } from './cronLabelEligibility';

export interface CronIssue {
  readonly number: number;
  readonly body?: string;
  readonly comments: { body: string }[];
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly labels: readonly { name: string }[];
  readonly title?: string;
}

export interface FilterResult {
  readonly eligible: boolean;
  readonly reason?: string;
  /** 'merge' for awaiting_merge issues; 'spawn' for all standard-eligible issues. */
  readonly action?: 'spawn' | 'merge';
  readonly adwId?: string;
}

export interface EligibleIssue {
  readonly issue: CronIssue;
  readonly action: 'spawn' | 'merge';
  readonly adwId?: string;
}

export interface OverlapDeferral {
  readonly issueNumber: number;
  readonly blockedBy: number;
  readonly overlapPaths: string[];
}

/**
 * Dedup signals for the cron. `spawns` is a fresh-spawn boot-window dedup set:
 * it prevents the cron from re-spawning a workflow it just started before the
 * child has had time to write its state or post its adw-id comment. It gates
 * ONLY the `stage === null` (fresh) path in `evaluateIssue` and must NOT
 * short-circuit the recovery stages (`retriable` / `phase_timeout` / an
 * `active` stage whose owner is dead); those are
 * deduped by the on-disk spawn gate (via `acquireIssueSpawnLock`). The merge
 * path uses the spawn lock on disk (via `shouldDispatchMerge`) rather than an
 * in-memory set.
 *
 * `isOptOutRemembered` answers for an issue this process opted out whose label
 * could not be written. Like `spawns`, it gates only the fresh path.
 */
export interface ProcessedSets {
  readonly spawns: ReadonlySet<number>;
  readonly isOptOutRemembered?: (issue: CronIssue) => boolean;
}

/**
 * `awaiting_merge` bypasses the grace period entirely — the original orchestrator
 * has already exited and there is no race condition risk.
 *
 * @param cancelledThisCycle   - Issue numbers that were cancelled earlier in the current
 *                               cycle and must be skipped once; this set is not persisted
 *                               across cycles.
 * @param labelRecovery        - Optional label-eligibility evaluator. Applied only on the
 *                               truly-fresh path (stage === null && adwId === null). When
 *                               omitted, legacy behaviour is preserved.
 */
export function evaluateIssue(
  issue: CronIssue,
  now: number,
  processed: ProcessedSets,
  gracePeriodMs: number,
  resolveStage: (comments: { body: string }[]) => StageResolution = resolveIssueWorkflowStage,
  cancelledThisCycle: ReadonlySet<number> = new Set(),
  labelRecovery?: (issue: CronIssue) => LabelRecoveryResult,
): FilterResult {
  if (cancelledThisCycle.has(issue.number)) {
    return { eligible: false, reason: 'cancelled' };
  }

  // Every stage: the take-over and merge branches spawn without passing
  // classifyAndSpawnWorkflow's opt-out gate.
  if (readAdwLabelNames(issue.labels.map((l) => l.name)).optOut) {
    return { eligible: false, reason: 'label:opt_out' };
  }

  // Resolve stage first so we can dispatch to the right dedup set. An issue
  // this process originally spawned legitimately re-enters the filter once it
  // transitions into awaiting_merge (merge orchestrator must be allowed to run)
  // or into a recoverable stage (abandoned → retriable → takeover must be
  // reachable without a cron restart).
  const resolution = resolveStage(issue.comments);

  // Dedup is handled by shouldDispatchMerge (spawn lock on disk), not an in-memory set.
  if (resolution.stage === 'awaiting_merge') {
    if (!resolution.adwId) {
      return { eligible: false, reason: 'awaiting_merge_no_adwid' };
    }
    return { eligible: true, action: 'merge', adwId: resolution.adwId };
  }

  // discarded bypasses grace period — this is a deliberate terminal decision,
  // never re-spawn regardless of how recent the last activity was.
  if (resolution.stage === 'discarded') {
    return { eligible: false, reason: 'discarded' };
  }

  // merge_blocked bypasses grace period — escalated merge awaiting an explicit
  // human `## Retry`. Never auto-spawned; recovery resets it to awaiting_merge.
  if (resolution.stage === 'merge_blocked') {
    return { eligible: false, reason: 'merge_blocked' };
  }

  // human_gated bypasses grace period — escalated resume awaiting an explicit
  // human `## Retry`. Never auto-spawned; recovery re-arms it to phase_timeout.
  if (resolution.stage === 'human_gated') {
    return { eligible: false, reason: 'human_gated' };
  }

  // review_failed bypasses grace period — review exhausted with unresolved blockers.
  // Never auto-spawned; `## Retry` re-arms it to phase_timeout so the review re-runs.
  if (resolution.stage === 'review_failed') {
    return { eligible: false, reason: 'review_failed' };
  }

  // worktree_lost bypasses grace period — the plan went with a removed worktree. Never auto-spawned,
  // so the planner never runs again on its own; `## Retry` re-arms it to phase_timeout.
  if (resolution.stage === 'worktree_lost') {
    return { eligible: false, reason: 'worktree_lost' };
  }

  const activityMs = resolution.lastActivityMs ?? new Date(issue.updatedAt).getTime();
  if (now - activityMs < gracePeriodMs) {
    return { eligible: false, reason: 'grace_period' };
  }

  const { stage } = resolution;
  if (stage === null) {
    // processedSpawns dedups the FRESH first spawn only: it guards the boot window
    // between this cron spawning a workflow and the child writing its state /
    // posting its adw-id comment (during which the issue still reads as fresh and
    // would be re-spawned every poll). It must NOT gate the recovery branches
    // below (retriable / phase_timeout): an abandoned issue this cron already
    // spawned must remain eligible for takeover, or it strands for the cron's
    // entire lifetime. The on-disk spawnGate (acquired in
    // evaluateCandidate / runWithOrchestratorLifecycle) is the authoritative
    // concurrency guard for in-progress work.
    if (processed.spawns.has(issue.number)) {
      return { eligible: false, reason: 'processed' };
    }
    // Only a fresh issue goes to the classifier. One worked since its Opt-Out must stay open to take-over and merge.
    if (processed.isOptOutRemembered?.(issue)) {
      return { eligible: false, reason: 'opt_out_remembered' };
    }
    // Issues with a non-null adwId bypass the gate and reach the existing
    // takeover machinery (evaluated by evaluateCandidate).
    if (resolution.adwId === null && labelRecovery) {
      const labelResult = labelRecovery(issue);
      if (!labelResult.eligible) {
        return { eligible: false, reason: `label:${labelResult.reason}` };
      }
    }
    return { eligible: true, action: 'spawn' };
  }
  if (stage === 'completed') {
    return { eligible: false, reason: 'completed' };
  }
  // Paused workflows are handled exclusively by the pause queue scanner
  if (stage === 'paused') {
    return { eligible: false, reason: 'paused' };
  }
  if (classifyStageString(stage) === 'active') {
    if (!resolution.ownerDead) return { eligible: false, reason: 'active' };
    // A dead owner can never advance its stage; evaluateCandidate recovers it.
    return { eligible: true, action: 'spawn', adwId: resolution.adwId ?? undefined };
  }
  if (classifyStageString(stage) === 'retriable') {
    return { eligible: true, action: 'spawn', adwId: resolution.adwId ?? undefined };
  }
  // phase_timeout: a watchdog-killed workflow whose orchestrator exited. Make it
  // eligible so trigger_cron routes it through evaluateCandidate (takeover), which
  // recovers it via reset-from-remote. Without this it falls through to the
  // unknown-stage exclusion below and strands forever.
  if (stage === 'phase_timeout') {
    return { eligible: true, action: 'spawn', adwId: resolution.adwId ?? undefined };
  }
  return { eligible: false, reason: `adw_stage:${stage}` };
}

/**
 * Production touched-files resolver: derives an issue's touched paths from its
 * body's `## Touched Files` / `## Relevant Files` section. Deterministic, no I/O.
 * It is the default `resolveTouchedFiles` for `filterEligibleIssues`, so the
 * region-overlap pass runs in the live cron and cannot be silently dropped at a
 * call site. Tests may inject a different resolver to drive the pass directly.
 */
export function resolveTouchedFilesFromBody(issue: CronIssue): string[] {
  return parseRelevantFilesSection(issue.body ?? '');
}

/**
 * Returns eligible issues (with action metadata) sorted oldest-first.
 *
 * A cross-issue region-overlap pass is applied to the eligible spawn candidates
 * after per-issue filtering. Overlapping pairs are serialized: the lower-numbered
 * issue in each cluster proceeds; others are deferred and recorded in
 * `overlapDeferrals`.
 */
export function filterEligibleIssues(
  issues: readonly CronIssue[],
  now: number,
  processed: ProcessedSets,
  gracePeriodMs: number,
  resolveStage?: (comments: { body: string }[]) => StageResolution,
  cancelledThisCycle: ReadonlySet<number> = new Set(),
  labelRecovery?: (issue: CronIssue) => LabelRecoveryResult,
  resolveTouchedFiles: (issue: CronIssue) => string[] = resolveTouchedFilesFromBody,
): { eligible: EligibleIssue[]; filteredAnnotations: string[]; overlapDeferrals: OverlapDeferral[] } {
  const initialEligible: EligibleIssue[] = [];
  const filteredAnnotations: string[] = [];

  for (const issue of issues) {
    const result = evaluateIssue(issue, now, processed, gracePeriodMs, resolveStage, cancelledThisCycle, labelRecovery);
    if (result.eligible) {
      initialEligible.push({
        issue,
        action: result.action ?? 'spawn',
        adwId: result.adwId,
      });
    } else {
      filteredAnnotations.push(`#${issue.number}(${result.reason})`);
    }
  }

  initialEligible.sort((a, b) => new Date(a.issue.createdAt).getTime() - new Date(b.issue.createdAt).getTime());

  const spawnCandidates = initialEligible.filter(e => e.action === 'spawn');
  if (spawnCandidates.length < 2) {
    return { eligible: initialEligible, filteredAnnotations, overlapDeferrals: [] };
  }
  const signals = spawnCandidates.map(e => ({
    issueNumber: e.issue.number,
    paths: resolveTouchedFiles(e.issue),
    inFlight: false,
  }));

  const overlapDeferrals: OverlapDeferral[] = [];
  const deferredNumbers = new Set<number>();

  for (const signal of signals) {
    const siblings = signals.filter(s => s.issueNumber !== signal.issueNumber);
    const decision = decideSerialization(signal, siblings);
    if (decision.serialize && decision.blockedBy !== undefined) {
      deferredNumbers.add(signal.issueNumber);
      overlapDeferrals.push({
        issueNumber: signal.issueNumber,
        blockedBy: decision.blockedBy,
        overlapPaths: decision.overlapPaths ?? [],
      });
      filteredAnnotations.push(`#${signal.issueNumber}(region_overlap:#${decision.blockedBy})`);
    }
  }

  const eligible = initialEligible.filter(e => !deferredNumbers.has(e.issue.number));
  return { eligible, filteredAnnotations, overlapDeferrals };
}
