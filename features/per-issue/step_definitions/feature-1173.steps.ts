/**
 * The scenarios of feature-1173.feature run the real webhook server against a target repository whose owner closed a Regression
 * Suite audit or a Promotion Proposal as completed. What they did is read from the forge writes the `gh` shadow recorded and from
 * the server's output.
 */

import { Given, Then, When } from '@cucumber/cucumber';
import assert from 'assert';

import { getMockServerState } from '../../../test/mocks/github-api-server.ts';
import type { RegressionWorld } from '../../regression/step_definitions/world.ts';
import { filedIssues, outputTail } from '../../regression/step_definitions/feature-1142-cron.ts';
import { decidedAuditNumber } from '../../regression/step_definitions/feature-1147-decision.ts';
import { OwnerClose, namesScenario, seedClosedProposal, seededProposalNumber, theFiledImplementationIssue } from '../../regression/step_definitions/feature-1146-decision.ts';
import { assertWebhookFiled, deliverIssueClosed, latestWebhookOutput } from '../../regression/step_definitions/feature-1173-webhook.ts';

const WEBHOOK_STEP_TIMEOUT_MS = 150_000;
const FILED_IMPLEMENTATION_LINE = 'filed implementation issue';
/** The router's line as it starts a pass, and each pass's own lines. */
const DECISION_PASS_LINES: readonly string[] = ['— running the', 'regressionAuditDecisionPass:', 'promotionDecisionPass:'];

/** Otherwise "files no issue" would hold for a forge that held nothing to act on. */
function assertDecidedButNotActedOn(issueNumber: number, what: string): void {
  const { issues, comments } = getMockServerState();
  const issue = issues[String(issueNumber)] as Record<string, unknown> | undefined;
  const closedAsCompleted = issue?.state === 'closed' && issue.state_reason === 'completed';
  assert.ok(closedAsCompleted, `Expected ${what} #${issueNumber} to be on the forge, closed as completed, but it is: state=${issue?.state}, state_reason=${issue?.state_reason}`);
  assert.deepStrictEqual(comments[String(issueNumber)] ?? [], [], `Expected ${what} #${issueNumber} not to have been acted on yet`);
}

/** Beside the issues already on the forge, so a decided audit seeded before it stays there. */
Given('the owner closed as completed the Promotion Proposal offering that scenario, with {string} ticked', async function (this: RegressionWorld, ticked: string) {
  await seedClosedProposal(this, OwnerClose.Completed, 1, [ticked], true);
});

When(
  'the webhook server receives the issues.closed delivery of that Promotion Proposal, labelled {string}, from the target repository',
  { timeout: WEBHOOK_STEP_TIMEOUT_MS },
  async function (this: RegressionWorld, label: string) {
    await deliverIssueClosed(this, { issueNumber: seededProposalNumber(this), label });
  },
);

Then(
  'the webhook filed exactly one implementation issue in the target repository, naming the scenario {string} of issue {int}',
  function (this: RegressionWorld, scenarioName: string, issueNumber: number) {
    const issue = theFiledImplementationIssue(this);
    assertWebhookFiled(this, FILED_IMPLEMENTATION_LINE, issue.number);
    assert.ok(namesScenario(issue, { issueNumber, scenarioName }), `Expected implementation issue #${issue.number} to name "${scenarioName}" of issue ${issueNumber}, but its body is:\n${issue.body}`);
  },
);

/** Beside the issues already on the forge, so the decided audit and proposal stay there. */
Given('the owner closed as completed issue {int} of the target repository', async function (this: RegressionWorld, issueNumber: number) {
  assert.ok(this.mockContext, 'mockContext must be initialised in a Before hook');
  const at = new Date().toISOString();
  const issue = { number: issueNumber, title: `Issue ${issueNumber}`, body: `Issue ${issueNumber} of the target repository.`, state: 'closed', state_reason: 'completed', closed_at: at, labels: [], createdAt: at, updatedAt: at };
  await this.mockContext.setState({ issues: { ...getMockServerState().issues, [String(issueNumber)]: issue } });
});

When(
  'the webhook server receives the issues.closed delivery of issue {int}, labelled {string}, from the target repository',
  { timeout: WEBHOOK_STEP_TIMEOUT_MS },
  async function (this: RegressionWorld, issueNumber: number, label: string) {
    assertDecidedButNotActedOn(decidedAuditNumber(this), 'Regression Suite audit');
    assertDecidedButNotActedOn(seededProposalNumber(this), 'Promotion Proposal');
    await deliverIssueClosed(this, { issueNumber, label });
  },
);

Then('the webhook filed no issue in the target repository', function (this: RegressionWorld) {
  const output = latestWebhookOutput(this);
  const filed = filedIssues(this).map((issue) => issue.title);
  assert.deepStrictEqual(filed, [], `Expected the webhook server to file no issue, but it filed: ${filed.join(', ')}`);
  const passLines = DECISION_PASS_LINES.filter((line) => output.includes(line));
  assert.deepStrictEqual(passLines, [], `Expected the webhook server to run no decision pass. Last output:\n${outputTail(output)}`);
});
