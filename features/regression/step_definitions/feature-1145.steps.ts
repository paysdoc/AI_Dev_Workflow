/**
 * The steps of the cron's weekly Promotion Proposal pass: the target repository's scenario configuration and Nominations, the
 * analysis the promotion analysis agent answers with, the pass and the poll after it, and the Thens that read the proposal the
 * cron filed from the forge writes the `gh` shadow recorded. A `@regression` scenario that carries `@subprocess` gets the mock
 * server and the subprocess harness from the suite's own hooks; this file has none.
 */

import { Given, Then, When } from '@cucumber/cucumber';
import assert from 'assert';

import type { RegressionWorld } from './world.ts';
import { emptyIssueQueue, labelsOf, outputTail, runCronWithDue, seedMergedPullRequest } from './feature-1142-cron.ts';
import { addPerIssueScenario, configureTarget } from './feature-1142-target.ts';
import {
  PAST_THE_GRACE_PERIOD_MS,
  PROMOTION_PROPOSAL_LABEL,
  keepProposalOpen,
  programAnalysisAgent,
  recordNomination,
  runProposalPass,
  theFiledProposal,
} from './feature-1145-proposal.ts';

const CRON_STEP_TIMEOUT_MS = 180_000;

Given(
  "the target repository's scenario configuration names the BDD framework {string}, the per-issue scenario directory {string} and the step definition directory {string}",
  function (this: RegressionWorld, framework: string, perIssueDirectory: string, stepDefinitionDirectory: string) {
    configureTarget(this, framework, perIssueDirectory, stepDefinitionDirectory);
  },
);

Given(
  'the target repository holds the Per-Issue Scenario {string} of issue {int}, whose pull request merged {int} days ago, with the nominated scenario {string}',
  async function (this: RegressionWorld, featurePath: string, issue: number, daysAgo: number, scenarioName: string) {
    addPerIssueScenario(this, featurePath, issue, scenarioName);
    await seedMergedPullRequest(this, issue, daysAgo);
    recordNomination(this, { issueNumber: issue, scenarioName, featurePath, merged: true });
  },
);

Given(
  'the promotion analysis agent writes for each candidate why it qualifies and how it fits the existing Regression Suite, including overlap with scenarios already there',
  function (this: RegressionWorld) {
    programAnalysisAgent(this);
  },
);

When('the cron runs with its weekly Promotion Proposal pass due', { timeout: CRON_STEP_TIMEOUT_MS }, async function (this: RegressionWorld) {
  await emptyIssueQueue(this);
  await runProposalPass(this);
});

When(
  "the cron polls again while the proposal its first run filed is still open and older than the cron's grace period",
  { timeout: CRON_STEP_TIMEOUT_MS },
  async function (this: RegressionWorld) {
    const proposal = theFiledProposal(this);
    await keepProposalOpen(this, proposal, PAST_THE_GRACE_PERIOD_MS);
    const output = await runCronWithDue(this, []);

    const poll = output.match(/POLL: [^\n]*/)?.[0] ?? '';
    assert.ok(poll.includes(`#${proposal.number}`), `Expected the cron's poll to have found the open proposal #${proposal.number}. Last output:\n${outputTail(output)}`);
  },
);

Then('the cron filed exactly one Promotion Proposal in the target repository', function (this: RegressionWorld) {
  theFiledProposal(this);
});

Then('that proposal carries the label {string} and the Promotion Proposal label', function (this: RegressionWorld, label: string) {
  const proposal = theFiledProposal(this);
  const labels = labelsOf(this, proposal.number);
  const missing = [label, PROMOTION_PROPOSAL_LABEL].filter((expected) => !labels.includes(expected));
  assert.deepStrictEqual(missing, [], `Expected Promotion Proposal #${proposal.number} to carry ${label} and ${PROMOTION_PROPOSAL_LABEL}, but its labels are: ${labels.join(', ') || 'none'}`);
});
