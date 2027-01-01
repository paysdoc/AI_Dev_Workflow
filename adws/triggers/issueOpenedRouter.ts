import type { IssueClassSlashCommand } from '../types/issueTypes';
import type { AdwLabelReading } from '../core/adwLabels';
import type { EligibilityResult } from './issueEligibility';
import type { LaunchBoundary } from '../core';
import { readAdwLabelNames } from '../core/adwLabels';
import { checkIssueEligibility } from './issueEligibility';
import { classifyAndSpawnWorkflow } from './webhookGatekeeper';
import type { ClassifyAndSpawnOutcome } from './webhookGatekeeper';
import { log } from '../core';
import type { LogLevel } from '../core';
import { logDeferral } from './webhookGatekeeper';

export type IssueOpenedRoute =
  | { kind: 'opt_out' }
  | { kind: 'conflict' }
  | { kind: 'classified'; classification: IssueClassSlashCommand }
  | { kind: 'infer' };

export type IssueOpenedOutcome = {
  status: 'opted_out' | 'opted_out_by_classification' | 'refused_multi_label' | 'deferred' | 'spawned_classified' | 'spawned_inferred';
  reason?: string;
};

export const MULTI_LABEL_REFUSAL_COMMENT =
  '**Multiple conflicting ADW labels detected — please clean up before ADW can process this issue.**\n\n' +
  'This issue has more than one `adw:<type>` label (e.g. `adw:bug`, `adw:feature`, `adw:chore`, `adw:pr_review`). ' +
  'ADW cannot determine which workflow to run when multiple classification labels are present.\n\n' +
  'Please remove all but one `adw:` classification label. Once only one `adw:<type>` label remains, ' +
  'the CRON recovery layer will pick this issue up automatically.';

/** opt-out takes unconditional precedence. */
export function decideIssueOpenedRoute(reading: AdwLabelReading): IssueOpenedRoute {
  if (reading.optOut) return { kind: 'opt_out' };
  if (reading.conflict) return { kind: 'conflict' };
  if (reading.classification !== null) return { kind: 'classified', classification: reading.classification };
  return { kind: 'infer' };
}

/** Accepts only array entries that are objects with a string `name`. */
export function extractPayloadLabelNames(issue: Record<string, unknown> | undefined): string[] {
  const labels = issue?.labels;
  if (!Array.isArray(labels)) return [];
  const names: string[] = [];
  for (const entry of labels) {
    if (entry !== null && typeof entry === 'object' && typeof (entry as Record<string, unknown>).name === 'string') {
      names.push((entry as Record<string, unknown>).name as string);
    }
  }
  return names;
}

export interface IssueOpenedRouterDeps {
  checkEligibility: (issueNumber: number, issueBody: string) => Promise<EligibilityResult>;
  classifyAndSpawn: (
    issueNumber: number,
    targetRepoArgs: string[],
    labelRouting?: { precomputedClassification?: IssueClassSlashCommand; issueTitle?: string; persistInferredLabel?: boolean },
  ) => Promise<ClassifyAndSpawnOutcome>;
  postComment: (issueNumber: number, body: string) => void;
  logger: (message: string, level?: LogLevel) => void;
}

export function buildDefaultIssueOpenedRouterDeps(boundary: LaunchBoundary): IssueOpenedRouterDeps {
  return {
    checkEligibility: (n, body) => checkIssueEligibility(n, body, boundary.providers),
    classifyAndSpawn: (n, args, lr) => classifyAndSpawnWorkflow(n, boundary, args, undefined, undefined, lr),
    postComment: (n, body) => boundary.providers.issueTracker.commentOnIssue(n, body),
    logger: log,
  };
}

export async function routeIssueOpened(
  params: {
    issueNumber: number;
    issueBody: string;
    issueTitle?: string;
    labelNames: string[];
    boundary: LaunchBoundary;
    targetRepoArgs: string[];
  },
  deps: IssueOpenedRouterDeps = buildDefaultIssueOpenedRouterDeps(params.boundary),
): Promise<IssueOpenedOutcome> {
  const { issueNumber, issueBody, issueTitle, labelNames, targetRepoArgs } = params;
  const route = decideIssueOpenedRoute(readAdwLabelNames(labelNames));

  if (route.kind === 'opt_out') {
    deps.logger(`Issue #${issueNumber}: opted out via adw:none`);
    return { status: 'opted_out' };
  }

  if (route.kind === 'conflict') {
    deps.postComment(issueNumber, MULTI_LABEL_REFUSAL_COMMENT);
    deps.logger(`Issue #${issueNumber}: refused — multiple adw:<type> labels; posted cleanup comment`);
    return { status: 'refused_multi_label' };
  }

  const eligibility = await deps.checkEligibility(issueNumber, issueBody);
  if (!eligibility.eligible) {
    logDeferral(issueNumber, eligibility);
    return { status: 'deferred', reason: eligibility.reason };
  }

  if (route.kind === 'classified') {
    await deps.classifyAndSpawn(issueNumber, targetRepoArgs, {
      precomputedClassification: route.classification,
      issueTitle,
    });
    return { status: 'spawned_classified' };
  }

  // route.kind === 'infer'
  const result = await deps.classifyAndSpawn(issueNumber, targetRepoArgs, { persistInferredLabel: true });
  if (result === 'opted_out_by_classification') {
    deps.logger(`Issue #${issueNumber}: opted out by Classification; nothing spawned`);
    return { status: 'opted_out_by_classification' };
  }
  return { status: 'spawned_inferred' };
}
