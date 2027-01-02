import type { Issue } from '@paysdoc/devplatform';
import { runClaudeAgentWithCommand } from '../agents/claudeAgent';
import {
  IssueClassSlashCommand,
  VALID_ISSUE_TYPES,
  OPT_OUT_ANSWER,
  log,
  getModelForCommand,
  getEffortForCommand,
} from '.';
import { extractLatestAdwId } from './workflowCommentParsing';
import { readAdwLabelNames } from './adwLabels';

/** `outcome` is optional so that a bare `{ issueType, success }` still reads as an Issue Type result. */
export interface IssueTypeClassification {
  outcome?: 'issue_type';
  issueType: IssueClassSlashCommand;
  success: boolean;
  adwId?: string;
  issueTitle?: string;
}

export interface OptOutClassification {
  outcome: 'opt_out';
  issueType?: undefined;
  adwId?: undefined;
  success: true;
  issueTitle?: string;
}

export type IssueClassificationResult = IssueTypeClassification | OptOutClassification;

export type ClassifierAnswer = IssueClassSlashCommand | typeof OPT_OUT_ANSWER;

/** The last answer in the output wins: reasoning that mentions an answer before the final one does not decide it. */
export function parseClassifierAnswer(output: string): ClassifierAnswer | null {
  const answers = [...VALID_ISSUE_TYPES, OPT_OUT_ANSWER].map(answer => answer.replace('/', '\\/')).join('|');
  const match = output.match(new RegExp(`(${answers})(?!.*(?:${answers}))`, 's'));
  return match ? match[1] as ClassifierAnswer : null;
}

function featureFallback(): IssueTypeClassification {
  return { outcome: 'issue_type', issueType: '/feature', success: false };
}

function describeOutcome(result: IssueClassificationResult): string {
  return result.outcome === 'opt_out' ? 'Opt-Out' : `issueType=${result.issueType}`;
}

async function classifyWithIssueCommand(
  issueContext: string,
  issueNumber: number,
  agentName: string,
  outputFile: string,
  issueBody?: string,
): Promise<IssueClassificationResult> {
  log(`classifyWithIssueCommand: starting heuristic classification for issue #${issueNumber}`);

  const result = await runClaudeAgentWithCommand(
    '/classify_issue',
    issueContext,
    agentName,
    outputFile,
    getModelForCommand('/classify_issue', issueBody),
    getEffortForCommand('/classify_issue', issueBody),
  );

  if (!result.success) {
    log(`Classification agent failed for issue #${issueNumber}, defaulting to /feature`, 'error');
    return featureFallback();
  }

  const output = result.output.trim();
  const truncatedOutput = output.length > 200 ? `${output.substring(0, 200)}...` : output;
  log(`classifyWithIssueCommand: raw AI output for issue #${issueNumber}: "${truncatedOutput}"`);

  const answer = parseClassifierAnswer(output);

  if (answer === null) {
    log(`classifyWithIssueCommand: could not parse command from AI output: "${truncatedOutput}"`, 'warn');
    log(`Could not parse classification for issue #${issueNumber}, defaulting to /feature`, 'error');
    return featureFallback();
  }

  log(`classifyWithIssueCommand: parsed command ${answer} from AI output for issue #${issueNumber}`);

  if (answer === OPT_OUT_ANSWER) {
    log(`Issue #${issueNumber} classified as Opt-Out via heuristic`, 'success');
    return { outcome: 'opt_out', success: true };
  }

  log(`Issue #${issueNumber} classified as ${answer} via heuristic`, 'success');
  return { outcome: 'issue_type', issueType: answer, success: true };
}

/**
 * The forge-neutral shape `classifyIssueForTrigger` needs: label *names*
 * (`string[]`), not the GitHub-shaped label objects `readAdwLabels` used to
 * read directly. Any `fetchIssue` implementation — a boundary's `IssueTracker`
 * or a legacy adapter — satisfies this by construction.
 */
export type ClassifiableIssue = Pick<Issue, 'number' | 'title' | 'body' | 'labels' | 'comments'>;

/**
 * Injectable deps for classifyIssueForTrigger. `fetchIssue` is required — a
 * bound provider has no repository parameter to get wrong, so there is no
 * legacy default left to fall back to. `classifyWith` is optional, defaulting
 * to the module-private `classifyWithIssueCommand`; tests inject a fake.
 */
export interface ClassifyIssueForTriggerDeps {
  fetchIssue: (issueNumber: number) => Promise<ClassifiableIssue>;
  classifyWith?: (
    issueContext: string,
    issueNumber: number,
    agentName: string,
    outputFile: string,
    issueBody?: string,
  ) => Promise<IssueClassificationResult>;
}

/**
 * The adw:* label override is enforced here — at the sole chokepoint all four
 * trigger paths (cron, issues.opened, issue_comment, dependency-closure) share —
 * rather than per-caller, so callers that omit labelRouting cannot silently fall
 * through to the LLM on a labeled issue.
 */
export async function classifyIssueForTrigger(
  issueNumber: number,
  deps: ClassifyIssueForTriggerDeps,
): Promise<IssueClassificationResult> {
  const classifyWith = deps.classifyWith ?? classifyWithIssueCommand;

  try {
    log(`Classifying issue #${issueNumber} for trigger...`);

    const issue = await deps.fetchIssue(issueNumber);
    log(`classifyIssueForTrigger: issue #${issueNumber} title="${issue.title}", body length=${issue.body?.length ?? 0}`);

    const labelReading = readAdwLabelNames(issue.labels);

    // The triggers read a failed label fetch as no labels, so adw:none can show here first.
    if (labelReading.optOut) {
      log(`Issue #${issueNumber}: carries adw:none, skipping AI classification`, 'success');
      return { outcome: 'opt_out', success: true, issueTitle: issue.title };
    }

    // Deterministic adw:* label override — a single adw:<type> classification label
    // bypasses AI classification on EVERY spawn path. Multiple conflicting adw:<type>
    // labels fall through to the heuristic, unchanged.
    if (labelReading.classification && !labelReading.conflict) {
      log(`Issue #${issueNumber}: adw:* label override -> ${labelReading.classification}, skipping AI classification`, 'success');
      return { outcome: 'issue_type', issueType: labelReading.classification, success: true, issueTitle: issue.title };
    }

    const issueContext = `**#${issue.number}: ${issue.title}**\n\n${issue.body}`;

    const heuristicResult = await classifyWith(
      issueContext,
      issueNumber,
      `trigger-classifier-${issueNumber}`,
      `/tmp/adw-trigger-classifier-${issueNumber}.jsonl`,
      issue.body,
    );

    if (heuristicResult.outcome === 'opt_out') {
      log(`Classification complete for issue #${issueNumber}: ${describeOutcome(heuristicResult)}, success=${heuristicResult.success}`, 'success');
      return { ...heuristicResult, issueTitle: issue.title };
    }

    // If no adwId from classification, scan comments for an existing one (retry path)
    const commentAdwId = heuristicResult.adwId ? null : extractLatestAdwId(issue.comments);
    if (commentAdwId) {
      log(`classifyIssueForTrigger: recovered adwId="${commentAdwId}" from issue #${issueNumber} comments`);
    }
    const adwId = heuristicResult.adwId ?? commentAdwId ?? undefined;

    log(`Classification complete for issue #${issueNumber}: ${describeOutcome(heuristicResult)}, success=${heuristicResult.success}`, heuristicResult.success ? 'success' : 'warn');
    return { ...heuristicResult, adwId, issueTitle: issue.title };
  } catch (error) {
    log(`Error classifying issue #${issueNumber}: ${error}`, 'error');
    return featureFallback();
  }
}

export async function classifyGitHubIssue(
  issue: ClassifiableIssue
): Promise<IssueClassificationResult> {
  try {
    log(`Classifying issue #${issue.number} (${issue.title})...`);

    const labelsText = issue.labels.join(', ') || 'none';
    log(`classifyGitHubIssue: issue #${issue.number} labels=[${labelsText}], body length=${issue.body?.length ?? 0}`);
    const issueContext = `**Title:** ${issue.title}
**Labels:** ${labelsText}

${issue.body || 'No description provided.'}`;

    const heuristicResult = await classifyWithIssueCommand(
      issueContext,
      issue.number,
      `classifier-${issue.number}`,
      `/tmp/adw-classifier-${issue.number}.jsonl`,
      issue.body,
    );
    log(`Classification complete for issue #${issue.number}: ${describeOutcome(heuristicResult)}, success=${heuristicResult.success}`, heuristicResult.success ? 'success' : 'warn');
    return heuristicResult;
  } catch (error) {
    log(`Error classifying issue #${issue.number}: ${error}`, 'error');
    return featureFallback();
  }
}

// Backward-compatible re-export from workflowMapping
export { getWorkflowScript } from './workflowMapping';
