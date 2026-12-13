/**
 * The step the per-issue cron scenarios of features 1168 and 1172 share: it reads the removal chore the real cron filed for the
 * Regression Suite audit the owner decided, from the forge writes the `gh` shadow recorded.
 */

import { Then } from '@cucumber/cucumber';
import assert from 'assert';

import type { RegressionWorld } from '../../regression/step_definitions/world.ts';
import { labelsOf } from '../../regression/step_definitions/feature-1142-cron.ts';
import { decidedAuditNumber, theFiledRemovalIssue } from '../../regression/step_definitions/feature-1147-decision.ts';

Then('the cron filed exactly one chore issue for the audit in the target repository', function (this: RegressionWorld) {
  const issue = theFiledRemovalIssue(this);
  const labels = labelsOf(this, issue.number);
  assert.ok(labels.includes('adw:chore'), `Expected removal issue #${issue.number} to carry adw:chore, but its labels are: ${labels.join(', ') || 'none'}`);
  const link = `Removes: Regression Suite audit #${decidedAuditNumber(this)}`;
  assert.ok(issue.body.split('\n').some((line) => line.trim() === link), `Expected removal issue #${issue.number} to hold the line "${link}", but its body is:\n${issue.body}`);
});
