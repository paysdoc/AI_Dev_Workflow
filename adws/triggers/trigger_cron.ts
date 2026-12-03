/**
 * Acts as a backlog sweeper: polls for deferred, missed, or newly-eligible
 * issues and processes them oldest-first with grace period, dependency,
 * and concurrency checks.
 * Start with: bunx tsx adws/triggers/trigger_cron.ts
 */

import { execSync, spawn } from 'child_process';
import * as fs from 'fs';
import { log, GRACE_PERIOD_MS, JANITOR_INTERVAL_CYCLES, HEARTBEAT_STALE_THRESHOLD_MS, HUNG_DETECTOR_INTERVAL_CYCLES, PER_ISSUE_SCENARIO_SWEEP_INTERVAL_CYCLES, DOCS_INDEX_SWEEP_INTERVAL_CYCLES, PROMOTION_PROPOSAL_INTERVAL_CYCLES, PROMOTION_DECISION_INTERVAL_CYCLES, getTargetRepoWorkspacePath, resolveClaudeCodePath, REPO_ROOT, assertCwdIsRepoRoot, buildLaunchBoundary, getGuardrailsProbeVerdict, buildClaudeLaunchEnv } from '../core';
import type { GitContext } from '@paysdoc/devplatform/git';
import type { LaunchBoundary } from '../core';
import type { BoundProviders, RepoIdentifier } from '@paysdoc/devplatform';
import { findHungOrchestrators, type HungDetectorDeps } from '../core/hungOrchestratorDetector';
import { AgentStateManager } from '../core/agentState';
import { readLocalRepoIdentity } from '../core/localRepoIdentity';
import { isActionableComment, isCancelComment, isRetryComment } from '../core/workflowCommentParsing';
import { hasUnaddressedComments } from '../forge/prCommentDetector';
import { provisionAdwLabels } from '../forge/adwLabelProvisioning';
import { readAuthGate, writeAuthGate, clearAuthGate, markGateSlackNotified, shouldSendDetectionSlack } from '../core/authGate';
import { sendSlackDetectionNotification, sendSlackRecoveryNotification } from '../core/slackNotifier';
import { markStatePausedAuthForLiveOrchestrator } from '../phases/authPause';
import { scanAuthQueue } from './scanAuthQueue';
import { AuthRequiredError } from '../types/agentTypes';
import { isProcessLive } from '../core/processLiveness';

import { resolveIssueWorkflowStage } from './cronStageResolver';
import { handleCancelDirective } from './cancelHandler';
import { handleRetryDirective, buildRetryHandlerDeps } from './retryHandler';
import { handleContinueDirective, buildContinueHandlerDeps } from './continueHandler';
import { checkIssueEligibility } from './issueEligibility';
import { classifyAndSpawnWorkflow, spawnDetached } from './webhookGatekeeper';
import { registerAndGuard } from './cronProcessGuard';
import { evaluateCandidate, type CandidateDecision } from './takeoverHandler';
import { releaseIssueSpawnLock } from './spawnGate';
import { createLaunchLedger } from './cronLaunchLedger';
import { resolveResumeSpawn } from '../core/resolveResumeSpawn';
import { resolvePrReviewSpawn } from './webhookHandlers';
import { scanPauseQueue } from './pauseQueueScanner';
import { probeRateLimit } from './rateLimitProbe';
import type { ScanningCronIdentity } from './pauseQueueDecider';
import { runJanitorPass } from './devServerJanitor';
import { runDeviceJanitorPass } from './deviceJanitor';
import { runPerIssueScenarioSweep } from './perIssueScenarioSweep';
import { runDocsIndexSweep } from './docsIndexSweep';
import { runPromotionProposalPass } from './promotionProposalPass';
import { runPromotionDecisionPass } from './promotionDecisionPass';
import { runRegressionAuditDecisionPass } from './regressionAuditDecisionPass';
import { runUpgradeRedriveScan, buildDefaultUpgradeRedriveDeps } from './upgradeRedrive';
import { resolveCronRepo, buildCronTargetRepoArgs } from './cronRepoResolver';
import { listCronOpenIssues } from './cronIssueListing';
import { filterEligibleIssues, resolveTouchedFilesFromBody } from './cronIssueFilter';
import { registerRegionOverlapBlocker } from './regionOverlapSignals';
import { shouldDispatchMerge } from './mergeDispatchGate';
import { fetchLinkedPRs } from '../forge/linkedPrDetector';
import { readAdwLabelNames } from '../core/adwLabels';
import { evaluateLabelRecovery } from './cronLabelEligibility';
import type { CronIssue } from './cronIssueFilter';

const POLL_INTERVAL_MS = 20_000;
const PR_POLL_INTERVAL_MS = 60_000;
const processedSpawns = new Set<number>();
const launchLedger = createLaunchLedger();
const processedPRs = new Set<number>();
let cycleCount = 0;

const { repoInfo: cronRepoInfo, targetRepo } = resolveCronRepo(process.argv.slice(2), readLocalRepoIdentity);

// This cron's own launch identity, handed to the pause-queue scanner so it acts only on the
// entries it owns. Derived once from the same resolveCronRepo result the launch boundary
// below is built from — never re-read from a fresh cwd-derived identity or GitContext.
const scanningCron: ScanningCronIdentity = { repoId: cronRepoInfo, selfHost: targetRepo === null };

// Module-scope launch boundary — built exactly once under the entry-script guard.
// Null when this module is imported by tests (guard does not fire).
let cronBoundary: LaunchBoundary | null = null;

// Build the launch boundary only when running as the cron script. Skipped when
// trigger_cron.ts is imported as a module (e.g. by BDD step definitions).
if (process.argv[1]?.replace(/\\/g, '/').includes('trigger_cron')) {
  cronBoundary = buildLaunchBoundary(targetRepo);
}

const cronGitContext: GitContext | null = cronBoundary?.gitContext ?? null;

/** The boundary-minted provider triple, bound to the same identity as `cronGitContext`. Null under the same conditions (module-import guard not fired). */
export function getCronProviders(): BoundProviders | null {
  return cronBoundary?.providers ?? null;
}

function buildTargetRepoArgs(): string[] {
  return buildCronTargetRepoArgs(
    cronRepoInfo,
    targetRepo,
    () => { try { return cronGitContext?.remoteUrl() ?? null; } catch { return null; } },
  );
}

/**
 * Hung-orchestrator sweep: detect wedged orchestrators, SIGKILL each, rewrite state to abandoned.
 * Exported so that integration tests can invoke the sweep logic directly without the cycle gate.
 * The optional `deps` parameter lets tests inject fake filesystem/liveness deps.
 */
export function runHungDetectorSweep(now: number, deps?: HungDetectorDeps): void {
  const hung = deps !== undefined
    ? findHungOrchestrators(now, HEARTBEAT_STALE_THRESHOLD_MS, deps)
    : findHungOrchestrators(now, HEARTBEAT_STALE_THRESHOLD_MS);
  for (const entry of hung) {
    log(`Hung orchestrator detected: adwId=${entry.adwId} pid=${entry.pid} stage=${entry.workflowStage} lastSeenAt=${entry.lastSeenAt}`, 'warn');
    try {
      process.kill(entry.pid, 'SIGKILL');
    } catch (err) {
      log(`SIGKILL failed for pid=${entry.pid}: ${err}`, 'warn');
    }
    try {
      AgentStateManager.writeTopLevelState(entry.adwId, { workflowStage: 'abandoned' });
    } catch (err) {
      log(`State rewrite failed for adwId=${entry.adwId}: ${err}`, 'warn');
    }
  }
}

/**
 * Binds the per-issue scenario sweep to the cron's launch-boundary
 * GitContext. Returns null when no launch context is available (e.g.
 * trigger_cron.ts imported as a module rather than launched as the entry
 * script) — the tick then skips the pass instead of falling back to a
 * cwd-derived identity.
 */
function boundPerIssueSweep(): (() => Promise<unknown>) | null {
  const boundary = cronBoundary; // local const so TS narrows inside the closure
  return boundary ? () => runPerIssueScenarioSweep({ boundary }) : null;
}

/** Same shape as boundPerIssueSweep, for the docs-index health sweep. */
function boundDocsIndexSweep(): (() => Promise<unknown>) | null {
  const boundary = cronBoundary;
  return boundary ? () => runDocsIndexSweep({ boundary }) : null;
}

/** Same shape as boundPerIssueSweep, for the weekly Promotion Proposal pass. */
function boundPromotionProposalPass(): (() => Promise<unknown>) | null {
  const boundary = cronBoundary;
  return boundary ? () => runPromotionProposalPass({ boundary }) : null;
}

/** Same shape as boundPerIssueSweep, for the Promotion Proposal decision pass. */
function boundPromotionDecisionPass(): (() => Promise<unknown>) | null {
  const boundary = cronBoundary;
  return boundary ? () => runPromotionDecisionPass({ boundary }) : null;
}

/** Same shape as boundPerIssueSweep, for the Regression Suite audit decision pass. */
function boundRegressionAuditDecisionPass(): (() => Promise<unknown>) | null {
  const boundary = cronBoundary;
  return boundary ? () => runRegressionAuditDecisionPass({ boundary }) : null;
}

/** The passes a tick runs on their cadence, so that a tick can be given its own. */
export interface CadencePasses {
  readonly promotionProposal: (() => Promise<unknown>) | null;
  readonly perIssueSweep: (() => Promise<unknown>) | null;
  readonly promotionDecision: (() => Promise<unknown>) | null;
  readonly regressionAuditDecision: (() => Promise<unknown>) | null;
  readonly docsIndexSweep: (() => Promise<unknown>) | null;
}

function boundCadencePasses(): CadencePasses {
  return {
    promotionProposal: boundPromotionProposalPass(),
    perIssueSweep: boundPerIssueSweep(),
    promotionDecision: boundPromotionDecisionPass(),
    regressionAuditDecision: boundRegressionAuditDecisionPass(),
    docsIndexSweep: boundDocsIndexSweep(),
  };
}

/**
 * Promotion Proposal dispatch: on a cadence-eligible cron cycle (cycleCount a multiple of
 * PROMOTION_PROPOSAL_INTERVAL_CYCLES, about daily) invokes the pass, which files one Promotion Proposal
 * for the repo of the cron's launch GitContext when no proposal is open and none was filed within
 * PROMOTION_PROPOSAL_INTERVAL_DAYS. The week is measured from the forge, not from cycleCount, which
 * restarts with every cron process. Off-cadence cycles are a no-op. When no launch context is available
 * the pass is skipped (logged), never falling back to a cwd-derived identity. Non-fatal — any escaped
 * throw is logged and swallowed so it can never abort the cron tick. Exported (with an injectable pass)
 * so tests can drive the cadence gate, the skip, and the swallow directly.
 */
export async function runPromotionProposalTick(
  cycleCount: number,
  pass: (() => Promise<unknown>) | null = boundPromotionProposalPass(),
): Promise<void> {
  if (cycleCount % PROMOTION_PROPOSAL_INTERVAL_CYCLES !== 0) return;
  if (pass === null) {
    log('promotionProposalPass: no launch GitContext available — skipping pass', 'warn');
    return;
  }
  try {
    await pass();
  } catch (error) {
    log(`promotionProposalPass: pass failed (non-fatal): ${error}`, 'error');
  }
}

/** `cycleCount` starts at 0 in every cron process and each tick pre-increments it. */
const FIRST_TICK_CYCLE = 1;

/**
 * Also the first tick after a start: `cycleCount` restarts with every cron process, so a cron restarted more often than
 * PROMOTION_DECISION_INTERVAL_CYCLES would otherwise never act on a decided proposal or audit. A repeated run is harmless:
 * each pass leaves a decision record and finds the issue it filed by its marker line.
 */
function isDecisionPassCycle(cycle: number): boolean {
  return cycle === FIRST_TICK_CYCLE || cycle % PROMOTION_DECISION_INTERVAL_CYCLES === 0;
}

/**
 * Promotion decision dispatch: in the first tick after the cron starts and on each cadence-eligible cron cycle (cycleCount a
 * multiple of PROMOTION_DECISION_INTERVAL_CYCLES, about daily) invokes the pass, which acts once on each Promotion Proposal of the
 * repo of the cron's launch GitContext that the owner closed or left open for 30 days. Other cycles are a no-op. When no launch
 * context is available the pass is skipped (logged), never falling back to a cwd-derived identity. Non-fatal — any escaped
 * throw is logged and swallowed so it can never abort the cron tick. Exported (with an injectable pass) so tests can drive the
 * cadence gate, the skip, and the swallow directly.
 */
export async function runPromotionDecisionTick(
  cycleCount: number,
  pass: (() => Promise<unknown>) | null = boundPromotionDecisionPass(),
): Promise<void> {
  if (!isDecisionPassCycle(cycleCount)) return;
  if (pass === null) {
    log('promotionDecisionPass: no launch GitContext available — skipping pass', 'warn');
    return;
  }
  try {
    await pass();
  } catch (error) {
    log(`promotionDecisionPass: pass failed (non-fatal): ${error}`, 'error');
  }
}

/**
 * Regression Suite audit decision dispatch: on the Promotion Proposal decision pass's cycles (the first tick after the cron
 * starts, and each multiple of PROMOTION_DECISION_INTERVAL_CYCLES, about daily) invokes the pass, which acts once on each
 * Regression Suite audit of the repo of the cron's launch GitContext that the owner closed; an open audit is never touched. Other
 * cycles are a no-op. When no launch context is available the pass is skipped (logged), never falling back to a cwd-derived
 * identity. Non-fatal — any escaped throw is logged and swallowed so it can never abort the cron tick. Exported (with an
 * injectable pass) so tests can drive the cadence gate, the skip, and the swallow directly.
 */
export async function runRegressionAuditDecisionTick(
  cycleCount: number,
  pass: (() => Promise<unknown>) | null = boundRegressionAuditDecisionPass(),
): Promise<void> {
  if (!isDecisionPassCycle(cycleCount)) return;
  if (pass === null) {
    log('regressionAuditDecisionPass: no launch GitContext available — skipping pass', 'warn');
    return;
  }
  try {
    await pass();
  } catch (error) {
    log(`regressionAuditDecisionPass: pass failed (non-fatal): ${error}`, 'error');
  }
}

/**
 * Per-issue scenario sweep dispatch: on a cadence-eligible cron cycle
 * (cycleCount a multiple of PER_ISSUE_SCENARIO_SWEEP_INTERVAL_CYCLES) invokes
 * the sweep, which TTL-removes stale per-issue scenarios from the repo of the
 * cron's launch GitContext and files that repo's removal chore for the step
 * definitions no feature file uses. Off-cadence cycles are a no-op. When no launch
 * context is available the pass is skipped (logged), never falling back to a
 * cwd-derived identity. Non-fatal — a transient git/gh failure, or any
 * escaped throw, is logged and swallowed so it can never abort the cron
 * tick. Exported (with an injectable sweep) so tests can drive the cadence
 * gate, the skip, and the swallow directly.
 */
export async function runPerIssueScenarioSweepTick(
  cycleCount: number,
  sweep: (() => Promise<unknown>) | null = boundPerIssueSweep(),
): Promise<void> {
  if (cycleCount % PER_ISSUE_SCENARIO_SWEEP_INTERVAL_CYCLES !== 0) return;
  if (sweep === null) {
    log('perIssueScenarioSweep: no launch GitContext available — skipping pass', 'warn');
    return;
  }
  try {
    await sweep();
  } catch (error) {
    log(`perIssueScenarioSweep: pass failed (non-fatal): ${error}`, 'error');
  }
}

/**
 * Docs-index health sweep dispatch: on a cadence-eligible cron cycle
 * (cycleCount a multiple of DOCS_INDEX_SWEEP_INTERVAL_CYCLES) invokes the
 * sweep, which repairs dangling entries/dead globs via a merged PR and
 * reconciles overlap/orphan/count violations into at most one open `hitl`
 * issue, against the repo of the cron's launch GitContext. Off-cadence
 * cycles are a no-op (the generous-cadence guarantee — git/gh actions must
 * not run every 20s tick). When no launch context is available the pass is
 * skipped (logged), never falling back to a cwd-derived identity. Non-fatal
 * — any escaped throw is logged and swallowed so it can never abort the cron
 * tick. Exported (with an injectable sweep) so tests can drive the cadence
 * gate, the skip, and the swallow directly.
 */
export async function runDocsIndexSweepTick(
  cycleCount: number,
  sweep: (() => Promise<unknown>) | null = boundDocsIndexSweep(),
): Promise<void> {
  if (cycleCount % DOCS_INDEX_SWEEP_INTERVAL_CYCLES !== 0) return;
  if (sweep === null) {
    log('docsIndexSweep: no launch GitContext available — skipping pass', 'warn');
    return;
  }
  try {
    await sweep();
  } catch (error) {
    log(`docsIndexSweep: pass failed (non-fatal): ${error}`, 'error');
  }
}

/**
 * Pause-queue scan dispatch: hands the scanner this cron's own launch identity (resolved
 * once at startup) and the real rate-limit probe. No cadence gate here — the scanner owns
 * PROBE_INTERVAL_CYCLES — and no swallow: a throw still reaches runGuardedTick, exactly as
 * before this dispatch was factored out. Exported (with an injectable scan) so tests can
 * drive the identity hand-off directly, following the file's injectable-tick idiom.
 */
export async function runPauseQueueScanTick(cycleCount: number, scan: typeof scanPauseQueue = scanPauseQueue): Promise<void> {
  await scan(cycleCount, probeRateLimit, { scanningCron });
}

export interface JanitorPasses {
  readonly devServers: () => Promise<void>;
  readonly devices: () => Promise<void>;
}

const JANITOR_PASSES: JanitorPasses = { devServers: () => runJanitorPass(), devices: () => runDeviceJanitorPass() };

/**
 * Janitor dispatch: on a cadence-eligible cron cycle (cycleCount a multiple of JANITOR_INTERVAL_CYCLES) runs the
 * dev-server janitor and then the device janitor, which removes the emulators and simulators that dead workflows left
 * behind under the same grace rules. Off-cadence cycles are a no-op. Exported (with injectable passes) so tests can drive
 * the cadence gate and the order directly, following the file's injectable-tick idiom.
 */
export async function runJanitorTick(cycleCount: number, passes: JanitorPasses = JANITOR_PASSES): Promise<void> {
  if (cycleCount % JANITOR_INTERVAL_CYCLES !== 0) return;
  await passes.devServers();
  await passes.devices();
}

/**
 * Runs one cron tick and contains any escaped rejection. `checkAndTrigger` is
 * fired-and-forgotten from the entry-script guard (initial call and the setInterval
 * callback); without this guard a single throw anywhere in the tick — e.g. the
 * janitor's discovery constructing a GitContext for a repo the GitHub App is not
 * installed on — became an unhandled rejection and Node killed the whole cron
 * process, which the webhook then respawned every ~5 minutes. The error is
 * logged (with its stack, since this is the catch-all of last resort) and the next
 * tick still runs. Exported with an injectable tick so tests can drive the swallow.
 */
export async function runGuardedTick(tick: () => Promise<void> = checkAndTrigger): Promise<void> {
  try {
    await tick();
  } catch (error) {
    const detail = error instanceof Error && error.stack ? error.stack : String(error);
    log(`checkAndTrigger: tick failed (non-fatal): ${detail}`, 'error');
  }
}

/**
 * One candidate whose takeover evaluation throws, for example a reset against a branch that was never
 * pushed, must not abort the tick for every candidate after it. evaluateCandidate has already released
 * its lock. Returns null for a failed evaluation, which is retried next cycle. Exported with an
 * injectable evaluator so tests can drive the containment directly.
 */
export function evaluateCandidateForTick(
  issueNumber: number,
  boundary: LaunchBoundary,
  evaluate: typeof evaluateCandidate = evaluateCandidate,
): CandidateDecision | null {
  try {
    return evaluate({ issueNumber, boundary });
  } catch (error) {
    const detail = error instanceof Error && error.stack ? error.stack : String(error);
    log(`Issue #${issueNumber}: takeover evaluation failed, retrying next cycle: ${detail}`, 'error');
    return null;
  }
}

function spawnTakeOver(issueNumber: number, adwId: string, targetRepoArgs: string[]): number | undefined {
  const state = AgentStateManager.readTopLevelState(adwId);
  if (!state) {
    // Defensive: state vanished between evaluateCandidate and here — preserve the prior SDLC default.
    return spawnDetached('bunx', ['tsx', 'adws/adwSdlc.tsx', String(issueNumber), adwId, ...targetRepoArgs]);
  }
  const { script, args } = resolveResumeSpawn(state);
  log(`Issue #${issueNumber}: resume routing → ${script}`, 'info');
  return spawnDetached('bunx', ['tsx', script, ...args, ...targetRepoArgs]);
}

/** Spawns the orchestrator for the existing adwId directly, skipping classification. */
function takeOverExistingAdwId(
  issueNumber: number,
  decision: Extract<CandidateDecision, { kind: 'take_over_adwId' }>,
  repoInfo: RepoIdentifier,
  targetRepoArgs: string[],
): void {
  const { adwId, derivedStage } = decision;
  log(`Issue #${issueNumber}: taking over adwId=${adwId} derivedStage=${derivedStage}`, 'success');
  let launchedPid: number | undefined;
  try {
    launchedPid = spawnTakeOver(issueNumber, adwId, targetRepoArgs);
  } finally {
    // The orchestrator takes this lock as its first startup step. Until it has, the ledger is all that tells the next
    // poll a launch is under way; a launch the ledger misses loses the lock at that step and exits before it writes
    // any state or spends a resume.
    releaseIssueSpawnLock(repoInfo, issueNumber);
  }
  // After the release: reading the child's start time must not lengthen the cron's hold on the lock.
  launchLedger.record(issueNumber, launchedPid);
}

/**
 * Returns true if the gate was set (caller should return early from checkAndTrigger).
 * Returns false if the gate is absent (normal operation continues).
 */
async function handleAuthGateTick(boundary: LaunchBoundary): Promise<boolean> {
  const gate = readAuthGate();
  if (gate === null) return false;

  const targetRepoArgs = buildTargetRepoArgs();
  let loggedIn = false;
  try {
    const resolvedPath = resolveClaudeCodePath();
    const statusOutput = execSync(`${resolvedPath} auth status --json`, {
      timeout: 15_000,
      env: buildClaudeLaunchEnv(),
    }).toString();
    const status = JSON.parse(statusOutput);
    loggedIn = status.loggedIn === true;
  } catch {
    loggedIn = false;
  }

  if (loggedIn) {
    clearAuthGate();
    const resumedCount = await scanAuthQueue(boundary, targetRepoArgs);
    await sendSlackRecoveryNotification({
      host: gate.host,
      clearedAt: new Date().toISOString(),
      resumedCount,
    });
    return true;
  }

  // loggedIn === false: SIGTERM live orchestrators, mark them paused_auth
  const agentsDir = 'agents';
  try {
    const entries = fs.readdirSync(agentsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const adwId = entry.name;
      const state = AgentStateManager.readTopLevelState(adwId);
      if (!state) continue;
      const pid = state.pid;
      const pidStartedAt = state.pidStartedAt ?? '';
      if (pid !== undefined && pidStartedAt && isProcessLive(pid, pidStartedAt)) {
        try { process.kill(pid, 'SIGTERM'); } catch { /* ESRCH: already gone */ }
        markStatePausedAuthForLiveOrchestrator(adwId);
      }
    }
  } catch { /* agents dir missing */ }

  const now = new Date();
  if (shouldSendDetectionSlack(gate, now)) {
    await sendSlackDetectionNotification({
      host: gate.host,
      adwId: gate.lastDetectedBy.adwId,
      issueNumber: gate.lastDetectedBy.issueNumber,
      agentName: gate.lastDetectedBy.agentName,
      firstDetectedAt: gate.firstDetectedAt,
    });
    markGateSlackNotified(now);
  }

  return true;
}

/** Boundary defaults to `cronBoundary` and passes to the ones bound to it (same idiom as `runPerIssueScenarioSweepTick`); exported so tests can drive one tick against a fake boundary and passes. */
export async function checkAndTrigger(boundary: LaunchBoundary | null = cronBoundary, passes: CadencePasses = boundCadencePasses()): Promise<void> {
  if (!boundary) {
    log('checkAndTrigger: no launch boundary (module imported, not launched) — skipping tick', 'warn');
    return;
  }

  // setInterval starts the next tick while this one may still be awaiting, so every gate reads this tick's cycle, never the shared counter.
  const cycle = ++cycleCount;

  if (await handleAuthGateTick(boundary)) return;

  await runPauseQueueScanTick(cycle);
  await scanAuthQueue(boundary, buildTargetRepoArgs());

  if (cycle % HUNG_DETECTOR_INTERVAL_CYCLES === 0) {
    runHungDetectorSweep(Date.now());
  }

  await runJanitorTick(cycle);

  // Before the sweep, so that a proposal filed in a tick shields its candidates from that tick's sweep.
  await runPromotionProposalTick(cycle, passes.promotionProposal);

  // The cadence gate, the no-launch-context skip, and the non-fatal swallow all live inside
  // runPerIssueScenarioSweepTick.
  await runPerIssueScenarioSweepTick(cycle, passes.perIssueSweep);

  // After the sweep: that sweep still keeps the candidates of a proposal decided in this tick, and the next one lists the
  // implementation issue that keeps the approved ones.
  await runPromotionDecisionTick(cycle, passes.promotionDecision);
  await runRegressionAuditDecisionTick(cycle, passes.regressionAuditDecision);

  // The gate and the non-fatal swallow both live inside runDocsIndexSweepTick.
  await runDocsIndexSweepTick(cycle, passes.docsIndexSweep);

  const now = Date.now();
  const cancelledThisCycle = new Set<number>();
  const issues = listCronOpenIssues(boundary.providers.issueTracker);
  const linkedPrs = fetchLinkedPRs(boundary.providers.codeHost);
  const labelRecovery = (issue: CronIssue) => evaluateLabelRecovery(issue, linkedPrs);
  const targetRepoArgs = buildTargetRepoArgs();

  // Scan all fetched issues for ## Cancel before filterEligibleIssues.
  // Cancelled issues are recorded in a per-cycle set so they are skipped
  // in this cycle and naturally re-evaluated on the next cycle.
  const cancelCwd = targetRepo
    ? getTargetRepoWorkspacePath(cronRepoInfo.owner, cronRepoInfo.repo)
    : undefined;
  for (const issue of issues) {
    const latestComment = issue.comments.length > 0 ? issue.comments[issue.comments.length - 1] : null;
    if (latestComment && isCancelComment(latestComment.body)) {
      handleCancelDirective(issue.number, issue.comments, boundary, cancelCwd, { spawns: processedSpawns });
      cancelledThisCycle.add(issue.number);
    } else if (latestComment && isRetryComment(latestComment.body)) {
      handleRetryDirective(issue.number, issue.comments, buildRetryHandlerDeps(boundary, targetRepoArgs));
      // No cancelledThisCycle add: the reset to awaiting_merge must be picked up
      // this cycle by filterEligibleIssues (the awaiting_merge hoist re-dispatches adwMerge).
    } else if (latestComment && isActionableComment(latestComment.body)) {
      // No cancelledThisCycle add, as for ## Retry: the re-armed phase_timeout must reach filterEligibleIssues this cycle.
      handleContinueDirective(issue.number, issue.comments, buildContinueHandlerDeps());
    }
  }

  const { eligible: candidates, filteredAnnotations, overlapDeferrals } = filterEligibleIssues(
    issues,
    now,
    { spawns: processedSpawns },
    GRACE_PERIOD_MS,
    resolveIssueWorkflowStage,
    cancelledThisCycle,
    labelRecovery,
    resolveTouchedFilesFromBody,
  );

  const candidateList = candidates.map(c => `#${c.issue.number}`).join(', ') || 'none';
  const filteredList = filteredAnnotations.join(', ') || 'none';
  log(`POLL: ${issues.length} open, ${candidates.length} candidate(s) [${candidateList}], filtered: ${filteredList}`);

  for (const deferral of overlapDeferrals) {
    log(`Issue #${deferral.issueNumber} deferred: region overlap with #${deferral.blockedBy} [${deferral.overlapPaths.join(', ')}]`);
    const deferredBody = issues.find(i => i.number === deferral.issueNumber)?.body ?? '';
    registerRegionOverlapBlocker(deferral, deferredBody, boundary.providers.issueTracker);
  }

  const repoInfo = cronRepoInfo;

  // Independent redrive pass: re-spawns adwUpgrade for a stranded #UPG (open,
  // adw:upgrade, not adw:blocked, no PR on its claim branch, spawn lock free/stale).
  // #UPG issues never appear in `candidates` (they read as reserved_label in the
  // standard filter), so this cannot disturb the loop below. A scan failure must
  // never abort the tick.
  try {
    runUpgradeRedriveScan(issues, repoInfo, targetRepoArgs, buildDefaultUpgradeRedriveDeps(repoInfo, boundary.providers.codeHost));
  } catch (error) {
    log(`upgradeRedrive: redrive scan failed (non-fatal): ${error}`, 'error');
  }

  for (const candidate of candidates) {
    const { issue, action, adwId } = candidate;

    // awaiting_merge: spawn merge orchestrator directly, skipping dependency/concurrency checks
    if (action === 'merge' && adwId) {
      if (!shouldDispatchMerge(repoInfo, issue.number)) {
        log(`merge orchestrator already in flight for issue #${issue.number}, deferring to next cycle`, 'info');
        continue;
      }
      log(`Spawning merge orchestrator for issue #${issue.number} adwId=${adwId}`, 'success');
      const child = spawn(
        'bunx',
        ['tsx', `${REPO_ROOT}/adws/adwMerge.tsx`, String(issue.number), adwId, ...targetRepoArgs],
        { detached: true, stdio: 'ignore', cwd: REPO_ROOT },
      );
      child.unref();
      continue;
    }

    if (launchLedger.isStarting(issue.number)) {
      log(`Issue #${issue.number}: the orchestrator this cron launched for it is still starting up, deferring`);
      continue;
    }

    const eligibility = await checkIssueEligibility(issue.number, issue.body || '', boundary.providers);
    if (!eligibility.eligible) {
      if (eligibility.reason === 'open_dependencies') {
        log(`Issue #${issue.number} deferred: open dependencies [${eligibility.blockingIssues?.join(', ')}]`);
      } else {
        log(`Issue #${issue.number} deferred: ${eligibility.reason}`);
      }
      // Don't add dependency-deferred issues to processedSpawns — re-check next cycle
      continue;
    }

    // Enforce the takeover decision before any spawn. This is the sole gate
    // for all standard (non-merge) candidates so a future maintainer cannot
    // introduce a parallel pre-check that bypasses it.
    const takeoverDecision = evaluateCandidateForTick(issue.number, boundary);
    if (takeoverDecision === null) continue;

    if (takeoverDecision.kind === 'defer_live_holder') {
      log(`Issue #${issue.number}: live holder (pid ${takeoverDecision.holderPid}) owns this issue, deferring`);
      continue;
    }

    if (takeoverDecision.kind === 'skip_terminal') {
      log(`Issue #${issue.number}: terminal stage "${takeoverDecision.terminalStage}", skipping spawn`);
      continue;
    }

    if (takeoverDecision.kind === 'escalate_human_gated') {
      log(`Issue #${issue.number}: resume cap reached, escalated adwId=${takeoverDecision.adwId} → human_gated (awaiting ## Retry)`, 'warn');
      continue;
    }

    // Only add to processedSpawns when actually spawning the SDLC workflow.
    // The merge path uses shouldDispatchMerge (spawn lock on disk) so an issue
    // spawned by this process can still be picked up by the merge path once it
    // transitions into awaiting_merge.
    processedSpawns.add(issue.number);

    if (takeoverDecision.kind === 'take_over_adwId') {
      takeOverExistingAdwId(issue.number, takeoverDecision, repoInfo, targetRepoArgs);
      continue;
    }

    // spawn_fresh: pass the pre-computed decision so classifyAndSpawnWorkflow
    // does not re-evaluate (the lock was already acquired by evaluateCandidate).
    // When the issue has a single adw:<type> label (recovery path), pass it as
    // precomputedClassification so the LLM classifier is skipped.
    const labelReading = readAdwLabelNames(issue.labels.map((l) => l.name));
    const labelRouting = labelReading.classification
      ? { precomputedClassification: labelReading.classification, issueTitle: issue.title }
      : undefined;
    log(`Triggering ADW workflow for backlog issue #${issue.number}${adwId ? ` (resuming adwId=${adwId})` : ''}`, 'success');
    try {
      await classifyAndSpawnWorkflow(issue.number, boundary, targetRepoArgs, adwId, takeoverDecision, labelRouting);
    } catch (err) {
      if (err instanceof AuthRequiredError) {
        writeAuthGate({ adwId: adwId ?? null, issueNumber: issue.number, agentName: err.agentName });
        log(`Auth gate set inside trigger_cron tick (issue #${issue.number}): ${err instanceof Error ? err.message : err}`, 'warn');
        return;
      }
      throw err;
    }
  }
}

function checkPRsForReviewComments(): void {
  const boundary = cronBoundary;
  if (!boundary) { log('checkPRsForReviewComments: no launch boundary (module imported, not launched) — skipping poll', 'warn'); return; }

  log('Polling for PRs with unaddressed review comments...');
  const prs = boundary.providers.codeHost.listOpenPullRequests();

  for (const pr of prs) {
    if (processedPRs.has(pr.number)) continue;
    try {
      if (hasUnaddressedComments(pr.number, boundary)) {
        processedPRs.add(pr.number);
        const target = resolvePrReviewSpawn(pr.number, boundary.providers);
        if (target === null) {
          log(`Skipping issue-less PR #${pr.number} (no ADW review)`);
          continue;
        }
        log(`Triggering ADW PR Review for PR #${pr.number} (issue #${target.issueNumber}, adwId ${target.adwId})`, 'success');
        const targetRepoArgs = buildTargetRepoArgs();
        const child = spawn('bunx', ['tsx', `${REPO_ROOT}/adws/adwPrReview.tsx`, String(target.issueNumber), target.adwId, ...targetRepoArgs], {
          detached: true,
          stdio: 'ignore',
          cwd: REPO_ROOT,
        });
        child.unref();
      }
    } catch (error) {
      log(`Error checking PR #${pr.number}: ${error}`, 'error');
    }
  }
}

// Only start the cron loop when running as the entry script.
// When imported by tests (e.g. BDD step definitions import runHungDetectorSweep),
// this guard prevents process.exit() from terminating the test runner.
if (process.argv[1]?.replace(/\\/g, '/').includes('trigger_cron')) {
  assertCwdIsRepoRoot();
  const cronRepoKey = `${cronRepoInfo.owner}/${cronRepoInfo.repo}`;
  const canProceed = registerAndGuard(cronRepoKey, process.pid);
  if (!canProceed) {
    log(`Another cron process is already running for ${cronRepoKey}, exiting duplicate`, 'warn');
    process.exit(0);
  }

  log('CRON trigger (backlog sweeper) started');
  // The webhook starts one cron per repository on its first event (ensureCronProcess), so this
  // is where a repository gets its adw:* labels — outside the webhook's request path, since
  // each label is a synchronous gh call.
  if (cronBoundary) provisionAdwLabels(cronBoundary);
  // Warm the guardrails probe verdict before processing any issue, so a failed
  // probe's fail-open Slack alert (see guardrailsGate.ts) fires at startup rather
  // than being deferred until the first target-repo spawn happens to trigger it.
  // Never fatal: getGuardrailsProbeVerdict() never throws, and a caught error
  // here must not prevent the cron loop from starting (fail-open).
  try {
    await getGuardrailsProbeVerdict();
  } catch (error) {
    log(`Guardrails probe warm-up failed (non-fatal): ${error}`, 'warn');
  }
  void runGuardedTick();
  setInterval(() => { void runGuardedTick(); }, POLL_INTERVAL_MS);
  checkPRsForReviewComments();
  setInterval(checkPRsForReviewComments, PR_POLL_INTERVAL_MS);
}
