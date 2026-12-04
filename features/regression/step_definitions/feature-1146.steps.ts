/**
 * The steps of the cron's Promotion Proposal decision pass: the proposal the owner closed as completed, the pass and a restarted
 * cron running it again, and the Thens that read what it did from the forge writes the `gh` shadow recorded and the target
 * repository's default branch. A `@regression` scenario that carries `@subprocess` gets the mock server and the subprocess
 * harness from the suite's own hooks; this file has none.
 */

import { Given, Then, When } from '@cucumber/cucumber';
import assert from 'assert';

import type { RegressionWorld } from './world.ts';
import { outputTail } from './feature-1142-cron.ts';
import {
  OwnerClose,
  commentsPostedOn,
  holdsDecisionRecord,
  isDeclineBranch,
  keepImplementationIssueOpen,
  mergedDeclinePullRequests,
  namesScenario,
  offeredCount,
  openedPullRequests,
  runDecisionPass,
  scenarioTagsOnDefaultBranch,
  seedClosedProposal,
  seededProposalNumber,
  subjectOfLastCommitTo,
  theFiledImplementationIssue,
} from './feature-1146-decision.ts';

const CRON_STEP_TIMEOUT_MS = 180_000;
const DECLINE_COMMIT = /^chore: decline /;

Given(
  'the owner closed as completed the Promotion Proposal offering those {word} scenarios, with {string} ticked',
  async function (this: RegressionWorld, offered: string, ticked: string) {
    await seedClosedProposal(this, OwnerClose.Completed, offeredCount(offered), [ticked]);
  },
);

When('the cron runs with its Promotion Proposal decision pass due', { timeout: CRON_STEP_TIMEOUT_MS }, async function (this: RegressionWorld) {
  await runDecisionPass(this);
});

When(
  'the cron is restarted and runs again with its Promotion Proposal decision pass due',
  { timeout: CRON_STEP_TIMEOUT_MS },
  async function (this: RegressionWorld) {
    await keepImplementationIssueOpen(this);
    await runDecisionPass(this);
  },
);

Then('the cron filed exactly one implementation issue in the target repository', function (this: RegressionWorld) {
  theFiledImplementationIssue(this);
});

Then('that implementation issue names the scenario {string} of issue {int}', function (this: RegressionWorld, scenarioName: string, issueNumber: number) {
  const issue = theFiledImplementationIssue(this);
  assert.ok(namesScenario(issue, { issueNumber, scenarioName }), `Expected implementation issue #${issue.number} to name "${scenarioName}" of issue ${issueNumber}, but its body is:\n${issue.body}`);
});

Then('the cron opened exactly one sweep pull request in the target repository', function (this: RegressionWorld) {
  const opened = openedPullRequests(this);
  assert.strictEqual(opened.length, 1, `Expected the cron to have opened exactly one pull request, but it opened ${opened.length}, from: ${opened.map((created) => created.head).join(', ') || 'none'}`);
  assert.ok(isDeclineBranch(opened[0].head), `Expected the one pull request the cron opened to decline Nominations, but it came from the branch ${opened[0].head}`);
});

Then(
  "the cron's merged sweep pull request replaced {string} with {string} on the scenario {string} of issue {int}",
  function (this: RegressionWorld, replaced: string, replacement: string, scenarioName: string, issue: number) {
    const merged = mergedDeclinePullRequests(this);
    assert.ok(merged.length > 0, `Expected the cron to have opened and merged a pull request declining the Nominations. Last output:\n${outputTail(this.lastOutput)}`);
    const tags = scenarioTagsOnDefaultBranch(this, issue, scenarioName);
    assert.ok(tags.includes(replacement) && !tags.includes(replaced), `Expected "${scenarioName}" of issue ${issue} to carry ${replacement} in place of ${replaced} on the default branch, but its tags are: ${tags.join(' ')}`);
    assert.match(subjectOfLastCommitTo(this, issue), DECLINE_COMMIT, `Expected the decline commit, merged through pull request #${merged.join(', #')}, to have changed the scenario of issue ${issue}`);
  },
);

Then('the cron commented on that Promotion Proposal exactly once', function (this: RegressionWorld) {
  const proposal = seededProposalNumber(this);
  const comments = commentsPostedOn(this, proposal);
  assert.strictEqual(
    comments.length,
    1,
    `Expected the cron, across all its runs, to have commented on Promotion Proposal #${proposal} exactly once, but it commented ${comments.length} time(s):\n${comments.join('\n---\n') || 'none'}\nLast output:\n${outputTail(this.lastOutput)}`,
  );
  assert.ok(holdsDecisionRecord(comments[0]), `Expected the one comment on Promotion Proposal #${proposal} to hold the decision record, but it reads:\n${comments[0]}`);
});
