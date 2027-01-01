import { vi } from 'vitest';
import { Platform } from '@paysdoc/devplatform';
import type { IssueTracker } from '@paysdoc/devplatform';
import type { LaunchBoundary } from '../../core';

export const REPO_INFO = { owner: 'acme', repo: 'target', platform: Platform.GitHub };
export const TARGET_ARGS = ['--target-repo', 'acme/target'];

export function makeBoundary(overrides: Partial<Pick<IssueTracker, 'fetchLabels' | 'listIssues' | 'closeIssue' | 'applyLabel' | 'fetchIssue' | 'commentOnIssue'>> = {}): LaunchBoundary {
  const issueTracker = {
    fetchLabels: vi.fn(() => [] as readonly string[]),
    listIssues: vi.fn(() => []),
    closeIssue: vi.fn(async () => true),
    applyLabel: vi.fn(),
    fetchIssue: vi.fn(),
    commentOnIssue: vi.fn(),
    ...overrides,
  } as unknown as IssueTracker;
  return { repoId: REPO_INFO, providers: { issueTracker } } as unknown as LaunchBoundary;
}
