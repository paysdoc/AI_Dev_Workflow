/**
 * Reads what the cron's Per-Issue Sweep did: from the forge writes the `gh` shadow recorded, and from the target repository's
 * default branch.
 */

import { Then } from '@cucumber/cucumber';
import assert from 'assert';

import type { RegressionWorld } from '../../regression/step_definitions/world.ts';
import {
  filedIssues,
  isOnDefaultBranch,
  mergedSweepPullRequests,
  outputTail,
  remoteFollowsDefaultBranch,
  subjectOfCommitDeleting,
} from '../../regression/step_definitions/feature-1142-cron.ts';

Then("the sweep's merged pull request removed {string} from the target repository's default branch", function (this: RegressionWorld, path: string) {
  const merged = mergedSweepPullRequests(this);
  assert.ok(merged.length > 0, `Expected the sweep to have opened and merged a pull request from its sweep branch. Last output:\n${outputTail(this.lastOutput)}`);
  assert.strictEqual(isOnDefaultBranch(this, path), false, `Expected ${path} to be gone from the target repository's default branch`);
  assert.match(subjectOfCommitDeleting(this, path), /^chore: sweep /, `Expected the sweep's commit, merged through pull request #${merged.join(', #')}, to have removed ${path}`);
  assert.ok(remoteFollowsDefaultBranch(this), "Expected the merge to have reached the target repository's origin/main");
});

Then('the cron filed no issue in the target repository', function (this: RegressionWorld) {
  const filed = filedIssues(this);
  assert.deepStrictEqual(filed.map((issue) => issue.title), [], `Expected the cron to file no issue, but it filed: ${filed.map((issue) => issue.title).join(', ')}`);
});
