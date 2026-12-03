/**
 * The scenarios of feature-1145.feature run the real cron against a target repository whose Per-Issue Scenarios hold
 * Nominations, with the weekly Promotion Proposal pass or the Per-Issue Sweep due. What the cron did is read from the forge
 * writes the `gh` shadow recorded, the target repository's default branch and the cron's output.
 */

import { Given, Then, When } from '@cucumber/cucumber';
import assert from 'assert';

import { readProposalCandidates } from '../../../adws/promotion/proposalBody.ts';
import type { RegressionWorld } from '../../regression/step_definitions/world.ts';
import { isOnDefaultBranch, outputTail, runCronWithSweepDue } from '../../regression/step_definitions/feature-1142-cron.ts';
import { addPerIssueScenario, perIssueFeatureOf } from '../../regression/step_definitions/feature-1142-target.ts';
import {
  A_WEEK_LATER_MS,
  cannedAnalysesOf,
  candidateLinesOf,
  candidateSectionOf,
  keepProposalOpen,
  recordNomination,
  runProposalPass,
  seedOpenProposal,
  seedOpenPullRequest,
  theFiledProposal,
} from '../../regression/step_definitions/feature-1145-proposal.ts';

const CRON_STEP_TIMEOUT_MS = 180_000;
/** The sweep logs one of these only once it has read the usage report of its cucumber-js dry run. */
const USAGE_REPORT_READ: readonly RegExp[] = [/no unused step definitions/, /filed removal issue #\d+/, /is still open — not filing another/];

Given(
  'the target repository holds the Per-Issue Scenario {string} of issue {int}, whose pull request is still open, with the nominated scenario {string}',
  async function (this: RegressionWorld, featurePath: string, issue: number, scenarioName: string) {
    addPerIssueScenario(this, featurePath, issue, scenarioName);
    await seedOpenPullRequest(this, issue);
    recordNomination(this, { issueNumber: issue, scenarioName, featurePath, merged: false });
  },
);

When(
  'the cron runs again a week later with its weekly Promotion Proposal pass due, while the proposal its first run filed is still open',
  { timeout: CRON_STEP_TIMEOUT_MS },
  async function (this: RegressionWorld) {
    const proposal = theFiledProposal(this);
    await keepProposalOpen(this, proposal, A_WEEK_LATER_MS);
    const output = await runProposalPass(this);

    const stillOpen = `Promotion Proposal #${proposal.number} is still open — not filing another`;
    assert.ok(output.includes(stillOpen), `Expected the pass to leave the Nominations to the open proposal #${proposal.number}. Last output:\n${outputTail(output)}`);
  },
);

Then('that proposal offers the scenario {string} of issue {int} with an unticked checkbox', function (this: RegressionWorld, scenarioName: string, issue: number) {
  const { body } = theFiledProposal(this);
  const lines = candidateLinesOf(body, issue, scenarioName);
  assert.strictEqual(lines.length, 1, `Expected the proposal to offer "${scenarioName}" of issue ${issue} on one checkbox line, but its body is:\n${body}`);
  assert.match(lines[0], /^- \[ \] /, `Expected the checkbox of "${scenarioName}" to be unticked: ${lines[0]}`);
});

Then('that proposal gives, under each candidate, the analysis the promotion analysis agent wrote for it', function (this: RegressionWorld) {
  const { body } = theFiledProposal(this);
  for (const analysis of cannedAnalysesOf(this)) {
    const section = candidateSectionOf(body, analysis.issueNumber);
    const missing = [analysis.qualification, analysis.fit, ...analysis.overlaps].filter((text) => !section.includes(text));
    assert.deepStrictEqual(missing, [], `Expected the section of issue #${analysis.issueNumber} to give the analysis the agent wrote, but it lacks: ${missing.join(' | ')}\n${section}`);
  }
});

Then('that proposal does not offer the scenario {string} of issue {int}', function (this: RegressionWorld, scenarioName: string, issue: number) {
  const { body } = theFiledProposal(this);
  const offered = readProposalCandidates(body).filter((reading) => reading.issueNumber === issue);
  assert.deepStrictEqual(offered, [], `Expected the proposal to offer no scenario of issue ${issue}, but its body is:\n${body}`);
  assert.ok(!body.includes(scenarioName), `Expected the proposal not to name "${scenarioName}", but its body is:\n${body}`);
});

Given('an open Promotion Proposal in the target repository offers the scenario {string} of issue {int}', async function (this: RegressionWorld, scenarioName: string, issue: number) {
  await seedOpenProposal(this, { issueNumber: issue, scenarioName, featurePath: perIssueFeatureOf(this, issue) });
});

When('the cron runs with its Per-Issue Sweep due while that Promotion Proposal is open', { timeout: CRON_STEP_TIMEOUT_MS }, async function (this: RegressionWorld) {
  const output = await runCronWithSweepDue(this);
  assert.ok(
    USAGE_REPORT_READ.some((line) => line.test(output)),
    `Expected the sweep to have read the usage report of its cucumber-js dry run and decided about the removal issue. Last output:\n${outputTail(output)}`,
  );
});

Then("the target repository's default branch still holds {string}", function (this: RegressionWorld, path: string) {
  assert.ok(isOnDefaultBranch(this, path), `Expected ${path} to be still on the target repository's default branch. Last output:\n${outputTail(this.lastOutput)}`);
});
