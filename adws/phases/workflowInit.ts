import { accessSync, constants as fsConstants } from 'fs';
import {
  log,
  setLogAdwId,
  getLogAdwId,
  ensureLogsDirectory,
  generateAdwId,
  resolveClaudeCodePath,
  type IssueClassSlashCommand,
  AgentStateManager,
  type AgentState,
  type AgentIdentifier,
  type RecoveryState,
  getNextStage,
  getProcessStartTime,
  allocateRandomPort,
  type TargetRepoInfo,
  ensureTargetRepoWorkspace,
  type ProjectConfig,
  type ModelUsageMap,
  loadProjectConfig,
  readAdwYmlConfig,
  type AdwYmlConfig,
  buildLaunchBoundary,
  bindWorkspaceContext,
  type LaunchBoundary,
  crossCheckRepoIdentity,
  sameRepoIdentity,
  branchPrefixMap,
  branchPrefixAliases,
  fetchIssueRecord,
  detectRecoveryState,
  isGitHubAppConfigured,
} from '../core';
import type { RepoIdentity } from '../types/agentTypes';
import type { ApplicationProfile } from '../core/applicationType';
import type { GitContext } from '@paysdoc/devplatform/git';
import type { WorkflowContext } from '../forge/workflowCommentsIssue';
import { GITHUB_PAT } from '../core/environment';
import type { BoundProviders, Issue, RepoContext, RepoIdentifier } from '@paysdoc/devplatform';
import { classifyGitHubIssue } from '../core/issueClassifier';
import type { IssueClassificationResult } from '../core/issueClassifier';
import { resolveWorkflowBranchName, readPersistedBranchName } from './branchNameResolution';
import { findExistingBranchForIssue, recoverAdwIdForBranch, buildDefaultBranchIdentityFallbackDeps } from './branchIdentityFallback';
import { deriveOrchestratorScript } from '../core/orchestratorLib';
import { copyClaudeAssetsToWorktree, ignoreSpecsInWorktree } from './worktreeSetup';
import { recordStartupFailure } from './startupFailureLog';
import { claimIssueSpawnLock } from './orchestratorLock';
import { postIssueStageComment } from './phaseCommentHelpers';
import { runUpgradeGate, buildDefaultUpgradeGateDeps } from './upgradeGate';
import { runApplicationTypeGate, buildApplicationTypeGateDeps } from './applicationTypeGate';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// Re-export worktree setup helpers so imports from this module still work
export { ensureGitignoreEntry, ensureGitignoreEntries, copyClaudeAssetsToWorktree } from './worktreeSetup';

export interface WorkflowConfig {
  issueNumber: number;
  adwId: string;
  issue: Issue;
  issueType: IssueClassSlashCommand;
  worktreePath: string;
  defaultBranch: string;
  logsDir: string;
  orchestratorStatePath: string;
  orchestratorName: AgentIdentifier;
  recoveryState: RecoveryState;
  ctx: WorkflowContext;
  branchName: string;
  applicationUrl: string;
  targetRepo?: TargetRepoInfo;
  repoContext?: RepoContext;
  projectConfig: ProjectConfig;
  adwYmlConfig: AdwYmlConfig;
  totalModelUsage?: ModelUsageMap;
  installContext?: string;
  /** Phase names already completed in a previous run (populated on pause/resume). */
  completedPhases?: string[];
  /** Absolute path to the top-level workflow state file: agents/{adwId}/state.json */
  topLevelStatePath: string;
  /** Launch-boundary GitContext for this orchestrator process. Always set in
   *  production by initializeWorkflow/initializePRReviewWorkflow; optional only
   *  so phase-test fixtures using `as unknown as WorkflowConfig` keep compiling. */
  gitContext?: GitContext;
  /** What the application type decides: always set in production by
   *  initializeWorkflow/initializePRReviewWorkflow; optional only so phase-test
   *  fixtures using `as unknown as WorkflowConfig` keep compiling. Read it through
   *  `requireApplicationProfile`, which never defaults. */
  applicationProfile?: ApplicationProfile;
}

/**
 * The boundary is the only source: with no caller-supplied identity, both the identity and the provider
 * instances come straight from the boundary — no repository is read a second time.
 * A caller-supplied identity that contradicts the boundary is refused rather than
 * served a second, ad-hoc-minted provider set naming a repository the boundary
 * never saw.
 * @throws when callerRepoId names a different repository than the boundary
 */
export function resolveWorkflowProviders(
  boundary: LaunchBoundary,
  callerRepoId?: RepoIdentifier,
): { repoId: RepoIdentifier; providers: BoundProviders } {
  const repoId = callerRepoId ?? boundary.repoId;
  if (!sameRepoIdentity(repoId, boundary.repoId)) {
    throw new Error(
      `resolveWorkflowProviders: caller-supplied repository ${repoId.owner}/${repoId.repo} does not match the launch boundary's ${boundary.repoId.owner}/${boundary.repoId.repo}`,
    );
  }
  return { repoId, providers: boundary.providers };
}

/**
 * Every trigger honours an Opt-Out before it spawns, a running orchestrator was started by a trigger that saw work or by an
 * operator, and a takeover re-classifies without reading labels. An Opt-Out here therefore stops nothing: the run
 * continues with the classifier's `/feature` fallback.
 */
function issueTypeForRunningOrchestrator(issueNumber: number, classification: IssueClassificationResult): IssueClassSlashCommand {
  if (classification.outcome !== 'opt_out') return classification.issueType;
  log(`Issue #${issueNumber}: classifier answered Opt-Out inside a running orchestrator; continuing as /feature`, 'warn');
  return '/feature';
}

type InitializeWorkflowOptions = { cwd?: string; issueType?: IssueClassSlashCommand; targetRepo?: TargetRepoInfo; repoId?: RepoIdentifier };

/**
 * Every trigger passes the adwId on the command line; `getLogAdwId()` covers a manual run that
 * failed after resolving one itself. The rethrow keeps the orchestrator's exit status.
 */
export async function initializeWorkflow(
  issueNumber: number,
  adwId: string | null,
  orchestratorName: AgentIdentifier,
  options?: InitializeWorkflowOptions,
): Promise<WorkflowConfig> {
  try {
    return await initializeWorkflowSteps(issueNumber, adwId, orchestratorName, options);
  } catch (error) {
    const knownAdwId = adwId ?? getLogAdwId();
    if (knownAdwId) recordStartupFailure(knownAdwId, orchestratorName, error);
    throw error;
  }
}

async function initializeWorkflowSteps(
  issueNumber: number,
  adwId: string | null,
  orchestratorName: AgentIdentifier,
  options?: InitializeWorkflowOptions,
): Promise<WorkflowConfig> {
  const claudePath = resolveClaudeCodePath();
  try {
    accessSync(claudePath, fsConstants.X_OK);
    log(`Pre-flight check passed: Claude CLI found at ${claudePath}`, 'info');
  } catch {
    throw new Error(
      `Pre-flight check failed: Claude CLI not found or not executable at ${claudePath}. Ensure 'claude' is installed and in PATH, or set CLAUDE_CODE_PATH in .env.`
    );
  }

  const targetRepo = options?.targetRepo;

  // Construct exactly one launch boundary for this orchestrator process — a GitContext
  // and the forge providers bound to that same identity. It is now the SOLE identity
  // source for this run: no repository parameter or local-remote read precedes it.
  let boundary: LaunchBoundary | undefined;
  try {
    boundary = buildLaunchBoundary(targetRepo ?? null);
  } catch { /* see the throw below */ }
  if (!boundary) {
    throw new Error('initializeWorkflow: launch boundary unavailable — providers cannot be resolved for this run');
  }

  const gitCtx = boundary.gitContext;
  const branchIdentityDeps = buildDefaultBranchIdentityFallbackDeps(boundary.gitContext);

  if (isGitHubAppConfigured() && !GITHUB_PAT) {
    throw new Error(
      'GitHub App is configured but GITHUB_PAT is not set. GITHUB_PAT is required for PR approval when using a GitHub App. Set GITHUB_PAT in your .env file.',
    );
  }

  // Before anything this run fetches or writes: a launch that loses the lock leaves the holder's state, worktree and
  // resume budget alone, and the trigger's next poll finds the issue held.
  if (!await claimIssueSpawnLock({ repoId: boundary.repoId, issueNumber, adwId, orchestratorName })) {
    log(`Issue #${issueNumber}: spawn lock already held by another orchestrator; exiting.`, 'warn');
    process.exit(0);
  }

  // Setup target repo workspace if targeting an external repository. This runs BEFORE
  // the issue fetch below: the boundary's provider mint is lazy and reads
  // .adw/providers.md from the workspace path (gitContext.basePath), so on a
  // first-clone target run nothing may touch boundary.providers before the clone
  // exists — doing so would silently default to GitHub and memoise that choice for
  // the whole run. ensureTargetRepoWorkspace's own getDefaultBranch thunk is safe
  // here: it is only invoked on the already-cloned (fetch) branch, never on a first
  // clone, where the workspace does not exist yet.
  let targetRepoWorkspacePath: string | undefined;
  if (targetRepo) {
    log(`Setting up target repo workspace for ${targetRepo.owner}/${targetRepo.repo}...`, 'info');
    targetRepoWorkspacePath = ensureTargetRepoWorkspace(targetRepo, () => boundary.providers.codeHost.getDefaultBranch());
    targetRepo.workspacePath = targetRepoWorkspacePath;
    log(`Target repo workspace: ${targetRepoWorkspacePath}`, 'success');
  }

  log('Fetching issue...', 'info');
  const issue = await fetchIssueRecord(boundary.providers.issueTracker, issueNumber);
  log(`Fetched issue: ${issue.title}`, 'success');

  // Detect recovery state early to reuse existing ADW ID and branch name
  const recoveryState = detectRecoveryState(issue.comments);

  // Classify issue type early so the deterministic-branch fallback can use it.
  let issueType: IssueClassSlashCommand;
  if (options?.issueType) {
    log(`Using pre-classified issue type: ${options.issueType}`, 'info');
    issueType = options.issueType;
  } else {
    log('Classifying issue type...', 'info');
    const classificationResult = await classifyGitHubIssue(issue);
    issueType = issueTypeForRunningOrchestrator(issueNumber, classificationResult);
    log(`Issue classified as: ${issueType}`, classificationResult.success ? 'success' : 'info');
  }

  // Resolve ADW ID: use provided, recovered from prior workflow comment, deterministic
  // branch fallback (when comment recovery failed), or generate a fresh ID last.
  // Guard: the fallback is only reached when BOTH `adwId` and `recoveryState.adwId` are
  // absent so the normal recovery path is byte-for-byte unchanged.
  let resolvedAdwId: string;
  if (adwId) {
    resolvedAdwId = adwId;
  } else if (recoveryState.adwId) {
    resolvedAdwId = recoveryState.adwId;
  } else {
    const existingBranch = findExistingBranchForIssue(issueType, issueNumber, branchIdentityDeps);
    const recoveredId = existingBranch ? recoverAdwIdForBranch(existingBranch, branchIdentityDeps) : null;
    if (recoveredId) {
      log(`Recovered adwId "${recoveredId}" from existing branch "${existingBranch}" (deterministic fallback)`, 'info');
      resolvedAdwId = recoveredId;
    } else {
      resolvedAdwId = generateAdwId(issue.title);
    }
  }
  setLogAdwId(resolvedAdwId);

  const frameworkRepoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

  log('===================================', 'info');
  log(`${orchestratorName}`, 'info');
  log(`Issue: #${issueNumber}`, 'info');
  log(`ADW ID: ${resolvedAdwId}`, 'info');
  try {
    const commitHash = gitCtx.headShort(frameworkRepoRoot);
    log(`ADW version: ${commitHash}`, 'info');
  } catch {
    // Not in a git repo or git unavailable — skip version logging
  }
  log('===================================', 'info');

  // Initialize logs early so agents can use the directory
  const logsDir = ensureLogsDirectory(resolvedAdwId);

  // Resolve default branch early — used by both the upgrade gate (below) and worktree setup.
  const defaultBranch = boundary.providers.codeHost.getDefaultBranch();

  // Upgrade gate: detect framework hash mismatch and park the issue if the target
  // repo's .adw/ is stale. Runs BEFORE worktree setup so a stale reused worktree's
  // local .adw-version cannot produce a false mismatch — the authoritative source is
  // origin/<default>:.adw-version on the remote. Losers park without ever creating a
  // feature worktree; the winner's claim push uses a temp worktree created inside
  // targetRepoWorkspacePath.
  if (targetRepo && targetRepoWorkspacePath) {
    const targetRepoArgs = [
      '--target-repo', `${targetRepo.owner}/${targetRepo.repo}`,
      ...(targetRepo.cloneUrl ? ['--clone-url', targetRepo.cloneUrl] : []),
    ];
    const outcome = await runUpgradeGate(
      {
        issueNumber,
        issueBody: issue.body,
        worktreePath: targetRepoWorkspacePath,
        defaultBranch,
        frameworkRepoRoot,
        targetRepoArgs,
      },
      buildDefaultUpgradeGateDeps(boundary.providers, targetRepoWorkspacePath, gitCtx),
    );
    if (outcome.action === 'parked') {
      log(
        `Upgrade gate: parked issue #${issueNumber} (${outcome.role}) on #${outcome.upgradeIssueNumber ?? '?'}; exiting before any workflow comment.`,
        'info',
      );
      process.exit(0);
    }
  }

  let worktreePath: string;
  let branchName = '';
  if (options?.cwd) {
    gitCtx.mergeLatestFromDefaultBranch(defaultBranch, options.cwd);
    worktreePath = options.cwd;
    log('Using provided worktree (merged latest code)', 'info');
  } else if (targetRepoWorkspacePath) {
    branchName = await resolveWorkflowBranchName({ adwId: resolvedAdwId, issueType, issue, logsDir, recoveryState }, branchIdentityDeps);
    worktreePath = gitCtx.ensureWorktree(branchName, defaultBranch);
    copyClaudeAssetsToWorktree(worktreePath, gitCtx);
    ignoreSpecsInWorktree(worktreePath);
    log(`Worktree path (target repo): ${worktreePath}`, 'info');
  } else {
    const persistedBranchName = readPersistedBranchName(resolvedAdwId);
    // Skip pattern discovery when a persisted name exists — never adopt a sibling worktree's branch.
    const issueWorktree = persistedBranchName ? null : gitCtx.findWorktreeForIssue([branchPrefixMap[issueType], ...branchPrefixAliases[issueType]], issueNumber);
    if (issueWorktree) {
      branchName = issueWorktree.branchName;
      worktreePath = issueWorktree.worktreePath;
      gitCtx.mergeLatestFromDefaultBranch(defaultBranch, worktreePath);
      gitCtx.copyEnvToWorktree(worktreePath);
      log(`Reusing existing worktree found by issue pattern at ${worktreePath}`, 'info');
    } else {
      branchName = await resolveWorkflowBranchName({ adwId: resolvedAdwId, issueType, issue, logsDir, recoveryState }, branchIdentityDeps);
      const existingWorktree = gitCtx.getWorktreeForBranch(branchName);
      if (existingWorktree) {
        log(`Reusing existing worktree at ${existingWorktree}`, 'info');
        gitCtx.mergeLatestFromDefaultBranch(defaultBranch, existingWorktree);
        gitCtx.copyEnvToWorktree(existingWorktree);
        worktreePath = existingWorktree;
      } else {
        worktreePath = gitCtx.ensureWorktree(branchName, defaultBranch);
        copyClaudeAssetsToWorktree(worktreePath, gitCtx);
        gitCtx.fetchAndResetToRemote(defaultBranch, worktreePath);
        // After the reset, which restores the tracked .gitignore and would discard the entry.
        ignoreSpecsInWorktree(worktreePath);
      }
    }
    log(`Worktree path: ${worktreePath}`, 'info');
  }

  // Create RepoContext early so it is available to board setup and subsequent phases.
  // When the resolved repoId matches the launch boundary's identity, reuse the
  // boundary-minted providers instead of resolving a second set.
  let repoContext: RepoContext | undefined;
  let repoIdForContext: RepoIdentifier | undefined;
  try {
    const resolved = resolveWorkflowProviders(boundary, options?.repoId);
    repoIdForContext = resolved.repoId;
    repoContext = bindWorkspaceContext(boundary, worktreePath, repoIdForContext);
  } catch (error) {
    log(`Failed to create RepoContext (falling back to direct API calls): ${error}`, 'info');
  }

  const orchestratorStatePath = AgentStateManager.initializeState(resolvedAdwId, orchestratorName);
  const topLevelStatePath = AgentStateManager.getTopLevelStatePath(resolvedAdwId);
  log(`State: ${orchestratorStatePath}`, 'info');
  log(`Logs: ${logsDir}`, 'info');

  const launchRepoIdentity: RepoIdentity = { owner: boundary.repoId.owner, repo: boundary.repoId.repo };

  // Cross-check (not source of truth): if a prior run persisted a divergent identity for
  // this adwId, fail closed before any worktree/gh work rather than operate on the wrong repo.
  const priorTopLevel = AgentStateManager.readTopLevelState(resolvedAdwId);
  crossCheckRepoIdentity(launchRepoIdentity, priorTopLevel?.repoIdentity);

  AgentStateManager.writeTopLevelState(resolvedAdwId, {
    adwId: resolvedAdwId,
    issueNumber,
    workflowStage: 'starting',
    orchestratorScript: deriveOrchestratorScript(orchestratorName),
    repoIdentity: launchRepoIdentity,
    // Conditionally include branchName so options.cwd path never clobbers a persisted name.
    ...(branchName ? { branchName } : {}),
    pid: process.pid,
    // Always written, even as undefined: the shallow merge would otherwise pair this pid with a previous run's start time.
    pidStartedAt: getProcessStartTime(process.pid) ?? undefined,
    // Written as undefined so the shallow merge drops a previous run's park: a starting run is no longer parked.
    parkReason: undefined,
    // The heartbeat's first beat lands one interval after the lifecycle lock; until then a resumed run's old value reads as hung.
    lastSeenAt: new Date().toISOString(),
  });

  const initialState: Partial<AgentState> = {
    adwId: resolvedAdwId,
    issueNumber,
    agentName: orchestratorName,
    pid: process.pid,
    execution: AgentStateManager.createExecutionState('running'),
    // Mirror the top-level write so both stores agree on branchName for new runs.
    ...(branchName ? { branchName } : {}),
  };
  AgentStateManager.writeState(orchestratorStatePath, initialState);
  AgentStateManager.appendLog(orchestratorStatePath, `Starting ${orchestratorName} workflow for issue #${issueNumber}`);

  // Fire-and-forget board setup — ensures the project board exists with all ADW columns
  if (repoContext?.boardManager) {
    const capturedBoardManager = repoContext.boardManager;
    const capturedRepoName = repoIdForContext?.repo ?? '';
    Promise.resolve().then(async () => {
      try {
        let boardId = await capturedBoardManager.findBoard();
        if (!boardId) {
          boardId = await capturedBoardManager.createBoard(capturedRepoName);
          log(`Created project board "${capturedRepoName}"`, 'success');
        }
        await capturedBoardManager.ensureColumns(boardId);
        log('Board columns verified', 'success');
      } catch (error) {
        log(`Board setup failed (non-blocking): ${error}`, 'warn');
      }
    });
  }

  const ctx: WorkflowContext = {
    issueNumber,
    adwId: resolvedAdwId,
    issueType,
  };

  let completedPhases: string[] | undefined;
  if (recoveryState.adwId) {
    // Prefer top-level phases map (new format) over metadata string array (legacy format)
    const topLevelState = AgentStateManager.readTopLevelState(recoveryState.adwId);
    if (topLevelState?.phases && Object.keys(topLevelState.phases).length > 0) {
      const fromPhasesMap = Object.entries(topLevelState.phases)
        .filter(([, entry]) => entry.status === 'completed')
        .map(([name]) => name);
      if (fromPhasesMap.length > 0) {
        completedPhases = fromPhasesMap;
        log(`Resume: found ${completedPhases.length} completed phase(s) from top-level phases map: ${completedPhases.join(', ')}`, 'info');
      }
    }

    if (!completedPhases) {
      const { findOrchestratorStatePath } = await import('../core/stateHelpers');
      const existingStatePath = findOrchestratorStatePath(recoveryState.adwId);
      if (existingStatePath) {
        const existingState = AgentStateManager.readState(existingStatePath);
        const meta = existingState?.metadata as Record<string, unknown> | undefined;
        if (Array.isArray(meta?.completedPhases) && meta.completedPhases.length > 0) {
          completedPhases = meta.completedPhases as string[];
          log(`Resume: found ${completedPhases.length} completed phase(s) from legacy metadata: ${completedPhases.join(', ')}`, 'info');
        }
      }
    }
  }

  if (recoveryState.canResume && recoveryState.lastCompletedStage) {
    log(`Recovery mode active: last completed stage was '${recoveryState.lastCompletedStage}'`, 'info');
    if (gitCtx.hasUncommittedChanges(worktreePath)) {
      log('Warning: There are uncommitted changes in the working directory', 'info');
    }
    if (recoveryState.branchName) ctx.branchName = recoveryState.branchName;
    if (recoveryState.planPath) ctx.planPath = recoveryState.planPath;
    if (recoveryState.prUrl) ctx.prUrl = recoveryState.prUrl;
    const nextStage = getNextStage(recoveryState.lastCompletedStage);
    ctx.resumeFrom = nextStage;
    if (repoContext) {
      postIssueStageComment(repoContext, issueNumber, 'resuming', ctx);
    }
  } else {
    if (repoContext) {
      postIssueStageComment(repoContext, issueNumber, 'starting', ctx);
    }
  }

  const loadedProjectConfig = loadProjectConfig(worktreePath);
  if (loadedProjectConfig.hasAdwDir) {
    log('Loaded project config from .adw/ directory', 'info');
  } else {
    log('No .adw/ directory found, using default project config', 'info');
  }

  // Before the port is allocated: a run that parks on a missing application type holds no port.
  const { projectConfig, applicationProfile } = runApplicationTypeGate(
    { adwId: resolvedAdwId, issueNumber, orchestratorStatePath, repoContext, worktreePath, defaultBranch },
    loadedProjectConfig,
    buildApplicationTypeGateDeps(gitCtx),
  );

  const adwYmlConfig = readAdwYmlConfig(worktreePath);
  log(`adw.yml unit-test gate: ${adwYmlConfig.unitTests ? 'enabled' : 'disabled'}`, 'info');

  const port = await allocateRandomPort();
  const applicationUrl = `http://localhost:${port}`;
  log(`Allocated port ${port} for dev server (${applicationUrl})`, 'info');
  AgentStateManager.appendLog(orchestratorStatePath, `Allocated port ${port} for dev server`);

  return {
    issueNumber,
    adwId: resolvedAdwId,
    issue,
    issueType,
    worktreePath,
    defaultBranch,
    logsDir,
    orchestratorStatePath,
    orchestratorName,
    recoveryState,
    ctx,
    branchName,
    applicationUrl,
    targetRepo,
    repoContext,
    projectConfig,
    applicationProfile,
    adwYmlConfig,
    completedPhases,
    topLevelStatePath,
    gitContext: gitCtx,
  };
}
