import {
  log,
  AgentStateManager,
  shouldExecuteStage,
  type ModelUsageMap,
  emptyModelUsageMap,
  type RecoveryState,
} from '../core';
import { createPhaseCostRecords, PhaseCostStatus, type PhaseCostRecord } from '../cost';
import { postIssueStageComment } from './phaseCommentHelpers';
import {
  runPlanAgent,
  getPlanFilePath,
  planFileExists,
  readPlanFile,
  correctPlanFileNaming,
} from '../agents';
import type { WorkflowConfig } from './workflowInit';
import { workflowLaunchContext } from './workflowRepoIdentity';
import { parkIfPlanLost } from './lostPlanGate';
import { deliverParentPrdForWorkflow } from './parentPrdDelivery';
import { BUILD_COMPLETE_MARKER } from './progressGate';
import { BoardStatus } from '@paysdoc/devplatform';

export async function executePlanPhase(config: WorkflowConfig): Promise<{ costUsd: number; modelUsage: ModelUsageMap; phaseCostRecords: PhaseCostRecord[] }> {
  const { recoveryState, orchestratorStatePath, orchestratorName, adwId, issueNumber, issue, issueType, ctx, worktreePath, logsDir, repoContext } = config;
  const phaseStartTime = Date.now();

  // Before the first await: in a parallel group, a park here ends the process before the phase beside this one has started.
  if (!planFileExists(issueNumber, worktreePath)) parkIfPlanLost(config, 'plan');

  if (repoContext) {
    await repoContext.issueTracker.moveToStatus(issueNumber, BoardStatus.InProgress);
  }

  if (shouldExecuteStage('classified', recoveryState)) {
    AgentStateManager.writeState(orchestratorStatePath, { issueClass: issueType });
    AgentStateManager.appendLog(orchestratorStatePath, `Issue classified as: ${issueType}`);
    ctx.issueType = issueType;
    if (repoContext) {
      postIssueStageComment(repoContext, issueNumber, 'classified', ctx);
    }
  }

  // Branch was already created during initializeWorkflow()
  const currentBranch = ctx.branchName || config.branchName || recoveryState.branchName || '';
  if (shouldExecuteStage('branch_created', recoveryState)) {
    log(`Using branch: ${currentBranch}`, 'success');
    ctx.branchName = currentBranch;

    AgentStateManager.writeState(orchestratorStatePath, { branchName: currentBranch });
    AgentStateManager.appendLog(orchestratorStatePath, `Branch created: ${currentBranch}`);
    if (repoContext) {
      postIssueStageComment(repoContext, issueNumber, 'branch_created', ctx);
    }
  } else {
    log('Skipping branch creation (already completed)', 'info');
    if (recoveryState.branchName) {
      ctx.branchName = recoveryState.branchName;
    }
  }

  const planPath = getPlanFilePath(issueNumber, worktreePath);
  ctx.planPath = planPath;
  let costUsd = 0;
  let modelUsage = emptyModelUsageMap();

  if (shouldExecuteStage('plan_created', recoveryState) && !planFileExists(issueNumber, worktreePath)) {
    if (repoContext) {
      postIssueStageComment(repoContext, issueNumber, 'plan_building', ctx);
    }
    log('Running Plan Agent...', 'info');

    const planAgentStatePath = AgentStateManager.initializeState(adwId, 'plan-agent', orchestratorStatePath);
    AgentStateManager.writeState(planAgentStatePath, {
      adwId,
      issueNumber,
      branchName: currentBranch,
      issueClass: issueType,
      agentName: 'plan-agent',
      parentAgent: orchestratorName,
      execution: AgentStateManager.createExecutionState('running'),
    });

    const parentPrdPath = await deliverParentPrdForWorkflow(config);
    const planResult = await runPlanAgent(issue, logsDir, issueType, planAgentStatePath, worktreePath, adwId, config.installContext, workflowLaunchContext(config), parentPrdPath);

    if (!planResult.success) {
      AgentStateManager.writeState(planAgentStatePath, {
        execution: AgentStateManager.completeExecution(
          AgentStateManager.createExecutionState('running'),
          false,
          planResult.output
        ),
      });
      throw new Error(`Plan Agent failed: ${planResult.output}`);
    }

    // Correct any swapped plan file naming before resolving the path
    correctPlanFileNaming(issueNumber, worktreePath);

    // Re-resolve the plan file path now that the plan agent has created the file
    const resolvedPlanPath = getPlanFilePath(issueNumber, worktreePath);
    ctx.planPath = resolvedPlanPath;

    AgentStateManager.writeState(planAgentStatePath, {
      planFile: resolvedPlanPath,
      output: planResult.output.substring(0, 1000),
      execution: AgentStateManager.completeExecution(
        AgentStateManager.createExecutionState('running'),
        true
      ),
    });

    AgentStateManager.writeState(orchestratorStatePath, { planFile: resolvedPlanPath });
    AgentStateManager.appendLog(orchestratorStatePath, `Plan created: ${resolvedPlanPath}`);

    const planFileContent = readPlanFile(issueNumber, worktreePath);
    if (!planFileContent) {
      log('Could not read plan file for summary, using agent output', 'info');
    }
    ctx.planOutput = planFileContent || planResult.output;
    if (repoContext) {
      postIssueStageComment(repoContext, issueNumber, 'plan_created', ctx);
    }
    costUsd = planResult.totalCostUsd || 0;
    if (planResult.modelUsage) modelUsage = planResult.modelUsage;
  } else {
    log('Skipping Plan Agent (plan already exists or completed)', 'info');
  }

  const phaseCostRecords = createPhaseCostRecords({
    workflowId: adwId,
    issueNumber,
    phase: 'plan',
    status: PhaseCostStatus.Success,
    retryCount: 0,
    contextResetCount: 0,
    durationMs: Date.now() - phaseStartTime,
    modelUsage,
  });

  return { costUsd, modelUsage, phaseCostRecords };
}

export const MAX_CONTINUATION_OUTPUT_LENGTH = 5000;

const COMPLETION_CHECK_INSTRUCTIONS = `## Completion Check

Do this first, before you change anything: check every step of the plan above against the git state of this worktree, both the work already committed and any uncommitted edits.

If every step is done, run the plan's validation commands. If they all pass, the build is complete. Make no further edits, and end your final message with this line, exactly as shown, on a line of its own:

${BUILD_COMPLETE_MARKER}

If a step is not done, or a validation command fails, do the first step that is not done, or fix what the failing command reports. Print that line only when every step is done and every validation command passes.

## Scope

Your task is the plan's steps, or the one failure you were handed, and nothing else. Code beyond it is allowed only when a plan step or an \`@adw-{N}\` scenario cannot pass without it. List every such addition under a \`## Beyond the plan\` heading, each with the step or scenario it unblocked; write "none" when there is nothing to list. Refactoring, hardening, extra tests, performance work and cleanup of code you did not write never qualify and are out of scope, whatever a coding guideline says about them.

Coding guidelines bind the lines you add or change. A pre-existing line that breaks a guideline stays as it is unless the plan names it.

Uncommitted edits outside the plan's steps are not work to continue. Do not extend them, and if one makes a validation command fail, revert it instead of repairing it.

## Verification

Run the \`@adw-{N}\` scenario you are working on, the plan's validation commands, the static checks of \`.adw/commands.md\` once at the end, and the full test suite once at the end. Unless a plan step names the command, do not start background processes, do not poll with \`sleep\`, do not re-run a suite that is already green, and do not run stress, fuzz, mutation or benchmark runs. The unit-test, scenario and review phases run every suite again after you.`;

/**
 * @param baseBranch - base/default branch to diff committed work against; when
 *   omitted with checkpoint commits present, falls back to generic branch-history inspection.
 * @param checkpointCommitsPresent - true when the build branch carries checkpoint commits
 *   beyond the base; directs the fresh agent to inspect committed git state as the source of
 *   truth. False (default) retains the pre-checkpoint prompt shape.
 */
export function buildContinuationPrompt(
  originalPlanContent: string,
  previousOutput: string,
  reason: 'token_limit' | 'compaction' | 'resumed_in_place' = 'token_limit',
  baseBranch?: string,
  checkpointCommitsPresent: boolean = false,
): string {
  const truncatedOutput = previousOutput.length > MAX_CONTINUATION_OUTPUT_LENGTH
    ? previousOutput.slice(-MAX_CONTINUATION_OUTPUT_LENGTH)
    : previousOutput;

  const reasonMessage = reason === 'compaction'
    ? 'terminated because Claude Code compacted the conversation context, which is lossy'
    : reason === 'resumed_in_place'
    ? 'interrupted before it finished — the previous orchestrator timed out or was abandoned'
    : 'terminated because it approached the token usage limit';

  if (!checkpointCommitsPresent) {
    return `${originalPlanContent}

## Continuation Context

The previous build agent was ${reasonMessage}.
Below is a summary of what the previous agent accomplished. Continue implementing
the plan from where the previous agent left off. Do NOT re-do work that was already completed.

<previous-agent-output>
${truncatedOutput}
</previous-agent-output>

${COMPLETION_CHECK_INSTRUCTIONS}`;
  }

  const committedStateInstructions = baseBranch
    ? `- \`git log --oneline --stat origin/${baseBranch}..HEAD\` — commits on this branch ahead of the base
- \`git diff origin/${baseBranch}...HEAD\` — net changes this branch introduces against the base`
    : `- \`git log --oneline --stat -30\` — recent commits on this branch
- \`git diff HEAD~10\` — recent changes (no base branch configured)`;

  return `${originalPlanContent}

## Continuation Context

You are a fresh build agent resuming an in-progress implementation. The previous build agent was ${reasonMessage}.

**The git state of this worktree is the authoritative record of what is already done — not the summary at the bottom of this prompt.** Earlier agents commit their progress at checkpoints, so completed work is durably recorded in git. Before writing any code, inspect that state and resume from the first step that is not yet done. Do NOT redo or revert work that is already present.

Inspect committed work (the authoritative record of completed work):
${committedStateInstructions}

Also inspect any uncommitted, not-yet-checkpointed work:
- \`git status\` and \`git diff\` (and \`git diff --staged\`) — edits a previous agent made within the current batch but had not yet committed.

Treat the union of the committed diff and the current working-tree changes as already implemented, then continue the plan from where it leaves off.

<previous-agent-output note="secondary hint only — may be stale or truncated; the git state above is authoritative">
${truncatedOutput}
</previous-agent-output>

${COMPLETION_CHECK_INSTRUCTIONS}`;
}

/**
 * Reuses the git-authoritative continuation framing from buildContinuationPrompt so the
 * agent inventories existing committed + uncommitted work and continues from the first
 * not-yet-done step, rather than restarting from scratch. Empty previous-output is
 * intentional: on a cross-orchestrator resume there is no in-process summary available,
 * and the git state is declared authoritative anyway.
 */
export function buildResumeInPlacePrompt(originalPlanContent: string, baseBranch?: string): string {
  return buildContinuationPrompt(originalPlanContent, '', 'resumed_in_place', baseBranch, true);
}

/**
 * canResume is a sound, simple trigger: the inventory-then-continue instruction
 * degrades gracefully to "start from step 1" when no partial build work is present
 * (e.g. a RESET-then-resume, or a resume that had not yet reached the build stage).
 */
export function shouldResumeBuildInPlace(recoveryState: RecoveryState): boolean {
  return recoveryState.canResume === true;
}
