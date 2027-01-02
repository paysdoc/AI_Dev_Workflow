/**
 * What ADW does once Classification answers Opt-Out, on every trigger path: it labels the issue `adw:none`, and nothing
 * else. The tracker is typed to `applyLabel` alone, so nothing here can post a comment.
 */

import { log } from '../core';
import { ADW_NONE_LABEL, readAdwLabelNames } from '../core/adwLabels';
import type { IssueTracker, RepoIdentifier } from '@paysdoc/devplatform';

type RepoName = Pick<RepoIdentifier, 'owner' | 'repo'>;

interface LabelledIssue {
  readonly number: number;
  readonly labels: readonly { readonly name: string }[];
}

/**
 * The issues this process has opted out. The label is what keeps ADW off an issue; this covers the one whose label could
 * not be written. Held in memory on purpose: after a restart such an issue is classified once more.
 */
const optedOut = new Set<string>();

function keyOf({ owner, repo }: RepoName, issueNumber: number): string {
  return `${owner}/${repo}#${issueNumber}`;
}

/** Does not throw when the label cannot be written: the verdict stands without it. */
export function applyOptOut(repoName: RepoName, issueNumber: number, issueTracker: Pick<IssueTracker, 'applyLabel'>): void {
  optedOut.add(keyOf(repoName, issueNumber));
  try {
    issueTracker.applyLabel(issueNumber, ADW_NONE_LABEL);
  } catch (error) {
    log(`Issue #${issueNumber}: could not write "${ADW_NONE_LABEL}", so only this process remembers the Opt-Out: ${error}`, 'warn');
  }
}

/** False once the issue carries a classification label: that is how a person makes ADW work an issue it opted out. */
export function isOptOutRemembered(repoName: RepoName, issue: LabelledIssue): boolean {
  return optedOut.has(keyOf(repoName, issue.number))
    && readAdwLabelNames(issue.labels.map((label) => label.name)).classification === null;
}
