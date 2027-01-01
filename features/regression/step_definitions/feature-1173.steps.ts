/**
 * The steps run the real webhook server, and after it the real cron, against a target repository whose owner closed a Regression
 * Suite audit as completed. What they did is read from the forge writes the `gh` shadow recorded and from their output. This file
 * has no hooks of its own: the suite's `@regression and (@subprocess or @webhook)` hooks supply the mock server and the subprocess
 * harness.
 */

import { Given, Then, When } from '@cucumber/cucumber';
import assert from 'assert';

import type { RegressionWorld } from './world.ts';
import { keepIssueOpen, labelsOf, outputTail, runCronWithDue } from './feature-1142-cron.ts';
import { addRegressionScenario, nameRegressionSuite, regressionKeyOf } from './feature-1147-suite.ts';
import { OwnerClose, assertPassRan, closeAuditOnForge, decidedAuditNumber, scenariosToRemove, seedOpenAudit, theFiledRemovalIssue } from './feature-1147-decision.ts';
import { assertWebhookFiled, deliverIssueClosed } from './feature-1173-webhook.ts';

const WEBHOOK_STEP_TIMEOUT_MS = 150_000;
const CRON_STEP_TIMEOUT_MS = 180_000;
const CHORE_LABEL = 'adw:chore';
const FILED_REMOVAL_LINE = 'filed audit removal issue';
const NOTHING_TO_DECIDE_LINE = 'regressionAuditDecisionPass: no Regression Suite audit awaits a decision';
/** The audit decision pass acts on an audit the owner closed, however long ago the command filed it. */
const AUDIT_FILED_DAYS_AGO = 1;

Given(
  "the target repository's scenario configuration names the regression scenario directory {string} and the Vocabulary Registry {string}",
  function (this: RegressionWorld, directory: string, vocabularyRegistry: string) {
    nameRegressionSuite(this, directory, vocabularyRegistry);
  },
);

Given("the target repository's Regression Suite holds the scenario {string} in {string}", function (this: RegressionWorld, scenarioName: string, featurePath: string) {
  addRegressionScenario(this, scenarioName, featurePath);
});

Given(
  'the owner closed as completed the audit issue the Regression Suite audit command filed for the target repository, with {string} ticked and {string} unticked',
  async function (this: RegressionWorld, ticked: string, unticked: string) {
    await seedOpenAudit(this, AUDIT_FILED_DAYS_AGO, ticked, unticked);
    await closeAuditOnForge(this, OwnerClose.Completed);
  },
);

When(
  'the webhook server receives the issues.closed delivery of that audit issue, labelled {string}, from the target repository',
  { timeout: WEBHOOK_STEP_TIMEOUT_MS },
  async function (this: RegressionWorld, label: string) {
    await deliverIssueClosed(this, { issueNumber: decidedAuditNumber(this), label });
  },
);

Then(
  'the webhook filed exactly one chore issue for the audit in the target repository, naming the regression scenario {string} for removal',
  function (this: RegressionWorld, scenarioName: string) {
    const issue = theFiledRemovalIssue(this);
    assertWebhookFiled(this, FILED_REMOVAL_LINE, issue.number);
    const labels = labelsOf(this, issue.number);
    assert.ok(labels.includes(CHORE_LABEL), `Expected removal issue #${issue.number} to carry ${CHORE_LABEL}, but its labels are: ${labels.join(', ') || 'none'}`);
    const link = `Removes: Regression Suite audit #${decidedAuditNumber(this)}`;
    assert.ok(issue.body.split('\n').some((line) => line.trim() === link), `Expected removal issue #${issue.number} to hold the line "${link}", but its body is:\n${issue.body}`);
    const key = regressionKeyOf(this, scenarioName);
    const listed = scenariosToRemove(issue.body).get(key.featurePath) ?? [];
    assert.ok(listed.includes(key.scenarioName), `Expected removal issue #${issue.number} to list "${scenarioName}" under ${key.featurePath}, but its body is:\n${issue.body}`);
  },
);

/** The mock keeps no issue the shadow filed, so the removal issue the webhook filed is put there first, as the forge holds it. */
When('the cron runs with its Regression Suite audit decision pass due', { timeout: CRON_STEP_TIMEOUT_MS }, async function (this: RegressionWorld) {
  const removalIssue = theFiledRemovalIssue(this);
  await keepIssueOpen(this, removalIssue.number, removalIssue);
  await runCronWithDue(this, ['PROMOTION_DECISION_INTERVAL_CYCLES']);
  assertPassRan(this);
});

Then('exactly one chore issue for the audit has been filed in the target repository, the one the webhook filed', function (this: RegressionWorld) {
  const issue = theFiledRemovalIssue(this);
  assertWebhookFiled(this, FILED_REMOVAL_LINE, issue.number);
  const cronOutput = assertPassRan(this);
  assert.ok(!cronOutput.includes(FILED_REMOVAL_LINE), `Expected the cron's audit decision pass to file no second removal issue. Last output:\n${outputTail(cronOutput)}`);
  assert.ok(cronOutput.includes(NOTHING_TO_DECIDE_LINE), `Expected the cron's audit decision pass to find the audit decided already. Last output:\n${outputTail(cronOutput)}`);
});
