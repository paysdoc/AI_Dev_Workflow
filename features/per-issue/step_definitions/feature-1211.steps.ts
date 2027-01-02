/**
 * The real cron runs as a child process through the hermetic subprocess harness, against an unlabelled issue the Claude CLI
 * stub answers the classifier for with an Opt-Out. What it did is read from the forge writes the `gh` shadow recorded, from
 * the launches the recorder caught and from its output. The Givens that open the issue and program the classifier are
 * feature 1208's. The scenarios carry no `@regression` tag, so these hooks set up the mock server and the harness themselves.
 */

import { After, Before, Given, Then, When } from '@cucumber/cucumber';
import assert from 'assert';
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from 'fs';
import { join } from 'path';

import { setupMockInfrastructure, teardownMockInfrastructure } from '../../../test/mocks/test-harness.ts';
import { POLL_LINE, keepIssueOpen, labelsOf, outputTail, runCronWithDue, type CronRun } from '../../regression/step_definitions/feature-1142-cron.ts';
import type { RegressionWorld } from '../../regression/step_definitions/world.ts';
import { runCleanup } from '../../regression/support/cleanup.ts';
import { runCronProbe } from '../../regression/support/subprocessDrivers.ts';
import { createSubprocessHarness, requireHarness, type SubprocessHarness } from '../../regression/support/subprocessHarness.ts';

const OWN_SUBPROCESS_SCENARIO = '@adw-1211 and @subprocess and not @regression';
const CRON_STEP_TIMEOUT_MS = 180_000;
/** Past the cron's grace period, which would otherwise hide a second classification. */
const AN_HOUR_MS = 60 * 60 * 1000;

Before({ tags: OWN_SUBPROCESS_SCENARIO }, async function (this: RegressionWorld) {
  this.mockContext = await setupMockInfrastructure();
  this.subprocess = createSubprocessHarness(this);
});

After({ tags: OWN_SUBPROCESS_SCENARIO }, async function (this: RegressionWorld) {
  await runCleanup(this);
  await teardownMockInfrastructure();
});

Then('the cron applied the label {string} to issue {int}', function (this: RegressionWorld, label: string, issueNumber: number) {
  const applied = labelsOf(this, issueNumber);
  assert.ok(applied.includes(label), `Expected the cron to apply "${label}" to issue #${issueNumber}, but it applied: ${applied.join(', ') || 'nothing'}. Last output:\n${outputTail(this.lastOutput)}`);
});

Then('the cron posted no comment on issue {int}', function (this: RegressionWorld, issueNumber: number) {
  const comments = this.getRecordedRequests()
    .filter((request) => request.method === 'POST' && request.url.endsWith(`/issues/${issueNumber}/comments`))
    .map((request) => request.body);
  assert.deepStrictEqual(comments, [], `Expected the cron to post no comment on issue #${issueNumber}`);
});

function refusedWritesLog(harness: SubprocessHarness): string {
  return join(harness.root, 'refused-label-writes.log');
}

/** A call the `gh` shadow refuses itself fails the whole run, so this script leads it and hands every other call on. */
Given('GitHub refuses every label write on issue {int}', function (this: RegressionWorld, issueNumber: number) {
  const harness = requireHarness(this);
  const gh = join(harness.ghBinDir, 'gh');
  const shadow = join(harness.ghBinDir, 'gh-shadow');
  renameSync(gh, shadow);
  writeFileSync(gh, [
    '#!/bin/sh',
    `if [ "$1 $2 $3" = "issue edit ${issueNumber}" ]; then`,
    '  case "$*" in',
    '    *" --add-label "*)',
    `      echo "$*" >> '${refusedWritesLog(harness)}'`,
    `      echo 'HTTP 403: Resource not accessible by integration' >&2`,
    '      exit 1 ;;',
    '  esac',
    'fi',
    `exec '${shadow}' "$@"`,
    '',
  ].join('\n'));
  chmodSync(gh, 0o755);
});

/** Empty until the third POLL line is complete, then the output from that line on. */
function fromTheThirdPoll(output: string): string {
  const third = [...output.matchAll(new RegExp(POLL_LINE, 'g'))][2];
  return third === undefined ? '' : output.slice(third.index);
}

const THREE_TICKS: CronRun = { dueEvery: 1, endingTick: fromTheThirdPoll };

When('the cron runs three ticks in one process', { timeout: CRON_STEP_TIMEOUT_MS }, async function (this: RegressionWorld) {
  await runCronWithDue(this, [], THREE_TICKS);
});

Then('the cron tried to apply the label {string} to issue {int} and GitHub refused it', function (this: RegressionWorld, label: string, issueNumber: number) {
  const log = refusedWritesLog(requireHarness(this));
  const refused = existsSync(log) ? readFileSync(log, 'utf-8').trim().split('\n') : [];
  assert.ok(
    refused.some((call) => call.startsWith(`issue edit ${issueNumber} `) && call.endsWith(`--add-label ${label}`)),
    `Expected the cron to try to apply "${label}" to issue #${issueNumber}. Refused calls: ${refused.join('; ') || 'none'}. Last output:\n${outputTail(this.lastOutput)}`,
  );
  assert.deepStrictEqual(labelsOf(this, issueNumber), [], `Expected no label to reach issue #${issueNumber}`);
});

/** The agent logs this line as it starts, into the output of the trigger that runs it. */
function classifierRuns(output: string, issueNumber: number): number {
  return output.split(`Starting trigger-classifier-${issueNumber} agent...`).length - 1;
}

Then('issue {int} was sent to the classifier exactly once', function (this: RegressionWorld, issueNumber: number) {
  const runs = classifierRuns(this.lastOutput, issueNumber);
  assert.strictEqual(runs, 1, `Expected issue #${issueNumber} to be sent to the classifier exactly once, but it was sent ${runs} time(s). Last output:\n${outputTail(this.lastOutput)}`);
});

const outputBeforeRestart = new WeakMap<RegressionWorld, string>();

/** The mock keeps no label the shadow wrote, so the issue goes back carrying the labels the first run applied to it. */
When(
  'the cron is restarted and polls again while issue {int} is still open, labelled as its first run left it',
  { timeout: CRON_STEP_TIMEOUT_MS },
  async function (this: RegressionWorld, issueNumber: number) {
    outputBeforeRestart.set(this, this.lastOutput);
    const filedAt = new Date(Date.now() - AN_HOUR_MS).toISOString();
    await keepIssueOpen(this, issueNumber, { title: `Issue ${issueNumber}`, body: '', filedAt });
    await runCronProbe(this);
  },
);

Then('issue {int} was sent to the classifier before the restart and not after it', function (this: RegressionWorld, issueNumber: number) {
  const before = outputBeforeRestart.get(this);
  assert.ok(before !== undefined, 'Expected the cron to have been restarted first');
  assert.ok(classifierRuns(before, issueNumber) > 0, `Expected issue #${issueNumber} to be sent to the classifier before the restart. Output before it:\n${outputTail(before)}`);
  assert.strictEqual(classifierRuns(this.lastOutput, issueNumber), 0, `Expected issue #${issueNumber} not to be sent to the classifier after the restart. Last output:\n${outputTail(this.lastOutput)}`);
});
