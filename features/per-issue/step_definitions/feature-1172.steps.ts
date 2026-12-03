/**
 * The scenario of feature-1172.feature starts the real cron with both decision passes, its Per-Issue Sweep, its docs-index sweep
 * and its Promotion Proposal pass on their daily cadence, and stops it at its first tick's poll. The first tick's cycle is no
 * multiple of that cadence, so a pass's line in that tick comes only from a pass the cron runs in the first tick after it starts.
 */

import { Then, When } from '@cucumber/cucumber';
import assert from 'assert';

import type { RegressionWorld } from '../../regression/step_definitions/world.ts';
import { POLL_LINE, cronOutputsOf, outputTail, runCronWithDue, type CronCadence } from '../../regression/step_definitions/feature-1142-cron.ts';

const CRON_STEP_TIMEOUT_MS = 180_000;
const ON_DAILY_CADENCE: readonly CronCadence[] = [
  'PROMOTION_DECISION_INTERVAL_CYCLES',
  'PER_ISSUE_SCENARIO_SWEEP_INTERVAL_CYCLES',
  'DOCS_INDEX_SWEEP_INTERVAL_CYCLES',
  'PROMOTION_PROPOSAL_INTERVAL_CYCLES',
];
const DECISION_PASS_LINES: readonly string[] = ['promotionDecisionPass:', 'regressionAuditDecisionPass:'];
/** Each of these passes logs under its label whenever it runs against this target repository, so a pass with no line did not run. */
const CADENCE_ONLY_PASS_LINES: readonly string[] = ['perIssueScenarioSweep', 'docsIndexSweep:', 'promotionProposalPass:'];

interface FirstTick {
  readonly output: string;
  readonly beforePoll: string;
}

function firstTickOf(world: RegressionWorld): FirstTick {
  const outputs = cronOutputsOf(world);
  const output = outputs[outputs.length - 1] ?? '';
  const poll = output.search(POLL_LINE);
  return { output, beforePoll: poll === -1 ? output : output.slice(0, poll) };
}

When(
  'the cron starts with both decision passes, its Per-Issue Sweep, its docs-index sweep and its Promotion Proposal pass on their daily cadence of {int} cycles, and runs until its first tick has polled',
  { timeout: CRON_STEP_TIMEOUT_MS },
  async function (this: RegressionWorld, cadence: number) {
    await runCronWithDue(this, ON_DAILY_CADENCE, { dueEvery: cadence, endingTick: (output) => output });
  },
);

Then("the Promotion Proposal decision pass and the Regression Suite audit decision pass each ran in the cron's first tick", function (this: RegressionWorld) {
  const { output, beforePoll } = firstTickOf(this);
  const missing = DECISION_PASS_LINES.filter((line) => !beforePoll.includes(line));
  assert.deepStrictEqual(missing, [], `Expected a line of each decision pass in the cron's first tick, before its poll, but none of ${missing.join(', ')} appeared. Last output:\n${outputTail(output)}`);
});

Then("the cron's first tick ran neither its Per-Issue Sweep, its docs-index sweep nor its Promotion Proposal pass", function (this: RegressionWorld) {
  const { output, beforePoll } = firstTickOf(this);
  const ran = CADENCE_ONLY_PASS_LINES.filter((line) => beforePoll.includes(line));
  assert.deepStrictEqual(ran, [], `Expected no line of the Per-Issue Sweep, the docs-index sweep or the Promotion Proposal pass in the cron's first tick, before its poll, but ${ran.join(', ')} appeared. Last output:\n${outputTail(output)}`);
});
