/**
 * Reads the Promotion Proposal the cron filed, from the forge writes the `gh` shadow recorded, and the target repository's
 * default branch.
 */

import { Then } from '@cucumber/cucumber';
import assert from 'assert';

import { readProposalCandidates } from '../../../adws/promotion/proposalBody.ts';
import type { RegressionWorld } from '../../regression/step_definitions/world.ts';
import { isOnDefaultBranch, outputTail } from '../../regression/step_definitions/feature-1142-cron.ts';
import { candidateLinesOf, theFiledProposal } from '../../regression/step_definitions/feature-1145-proposal.ts';

Then('that proposal offers the scenario {string} of issue {int} with an unticked checkbox', function (this: RegressionWorld, scenarioName: string, issue: number) {
  const { body } = theFiledProposal(this);
  const lines = candidateLinesOf(body, issue, scenarioName);
  assert.strictEqual(lines.length, 1, `Expected the proposal to offer "${scenarioName}" of issue ${issue} on one checkbox line, but its body is:\n${body}`);
  assert.match(lines[0], /^- \[ \] /, `Expected the checkbox of "${scenarioName}" to be unticked: ${lines[0]}`);
});

Then('that proposal does not offer the scenario {string} of issue {int}', function (this: RegressionWorld, scenarioName: string, issue: number) {
  const { body } = theFiledProposal(this);
  const offered = readProposalCandidates(body).filter((reading) => reading.issueNumber === issue);
  assert.deepStrictEqual(offered, [], `Expected the proposal to offer no scenario of issue ${issue}, but its body is:\n${body}`);
  assert.ok(!body.includes(scenarioName), `Expected the proposal not to name "${scenarioName}", but its body is:\n${body}`);
});

Then("the target repository's default branch still holds {string}", function (this: RegressionWorld, path: string) {
  assert.ok(isOnDefaultBranch(this, path), `Expected ${path} to be still on the target repository's default branch. Last output:\n${outputTail(this.lastOutput)}`);
});
