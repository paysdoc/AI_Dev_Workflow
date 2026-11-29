/**
 * Pure. The chore issue ADW files for the scenarios the owner unticked in a Regression Suite audit closed as completed, which the
 * chore pipeline builds unattended, and the marker line by which a later pass finds it already filed.
 */

import { REGRESSION_AUDIT_REMOVAL_LABELS } from '../core/adwLabels.ts';
import { codeSpan } from '../core/unusedStepIssueBody.ts';
import type { ImplementationIssueRef } from './promotionImplementationIssue.ts';
import type { ProposalIssueSpec } from './proposalBody.ts';
import type { AuditScenarioKey } from './regressionAudit.ts';

export const AUDIT_REMOVAL_MARKER_PREFIX = 'Removes: Regression Suite audit #';

export interface AuditRemovalInput {
  readonly auditNumber: number;
  readonly removed: readonly AuditScenarioKey[];
}

/** The decision pass reads no `.adw/scenarios.md`, so the steps name its sections, which the chore reads in its own checkout. */
const INSTRUCTIONS: readonly string[] = [
  '## What to do',
  '',
  '- Delete each scenario listed above from its feature file: every scenario of that name in that file. Delete a feature file that is left with no scenario.',
  '- Leave every scenario not listed as it is. A listed scenario that is already gone from the default branch needs nothing.',
  "- Delete the step definitions that no remaining feature file uses, in the step-definition directories that `## Step Def Directory` of `.adw/scenarios.md` names, with the helpers, fixtures and imports only they used. Find them with the BDD framework's dry run, and delete a file left empty.",
  "- Prune the Vocabulary Registry, the file that `## Vocabulary Registry` of `.adw/scenarios.md` names, to the phrases a remaining Regression Suite scenario's steps still use.",
  "- Write no new scenario and no unit test. The repository's static checks and its `@regression` scenarios must pass.",
];

function featureFiles(removed: readonly AuditScenarioKey[]): readonly string[] {
  return [...new Set(removed.map((key) => key.featurePath))];
}

function fileBlock(featurePath: string, removed: readonly AuditScenarioKey[]): string[] {
  const names = removed.filter((key) => key.featurePath === featurePath).map((key) => `- ${codeSpan(key.scenarioName)}`);
  return [`### ${codeSpan(featurePath)}`, '', ...names, ''];
}

function markerLineOf(auditNumber: number): RegExp {
  return new RegExp(`^\\s*${AUDIT_REMOVAL_MARKER_PREFIX}${auditNumber}\\s*$`, 'm');
}

export function buildAuditRemovalIssue({ auditNumber, removed }: AuditRemovalInput): ProposalIssueSpec {
  const files = featureFiles(removed);
  const body = [
    `${AUDIT_REMOVAL_MARKER_PREFIX}${auditNumber}`,
    '',
    `The owner decided Regression Suite audit #${auditNumber} by closing it as completed with the scenarios below unticked. The pull request merges without a further human gate once the test and review phases pass.`,
    '',
    '## Scenarios to remove',
    '',
    ...files.flatMap((featurePath) => fileBlock(featurePath, removed)),
    ...INSTRUCTIONS,
    '',
    '## Touched Files',
    '',
    ...files.map((featurePath) => `- ${codeSpan(featurePath)}`),
  ].join('\n');
  const count = `${removed.length} scenario${removed.length === 1 ? '' : 's'}`;
  return { title: `chore: remove ${count} from the Regression Suite after Regression Suite audit #${auditNumber}`, body, labels: [...REGRESSION_AUDIT_REMOVAL_LABELS] };
}

/** The lowest-numbered issue, open or closed, whose body holds the marker line of exactly that audit; null when none does. */
export function auditRemovalIssueFor(auditNumber: number, issues: readonly ImplementationIssueRef[]): ImplementationIssueRef | null {
  const markerLine = markerLineOf(auditNumber);
  const filed = issues.filter((issue) => markerLine.test(issue.body));
  if (filed.length === 0) return null;
  return filed.reduce((lowest, issue) => (issue.number < lowest.number ? issue : lowest));
}
