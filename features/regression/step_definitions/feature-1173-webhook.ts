/**
 * Runs the real webhook server as a child process through the hermetic subprocess harness, posts one `issues` delivery with the
 * action `closed` to the port the server names, and keeps what the server logged, so the Thens read the number of an issue it
 * filed from its line, as they read the cron's. The delivery goes only to the port the server names: a real webhook server on
 * the host may hold the default one.
 *
 * The server is stopped only once it has logged the end of the closed-issue cleanup and of every decision pass it started: a
 * pass logs its filing before it records its decision, so a server stopped earlier would leave the issue undecided, and would
 * leave the pass's lock behind.
 */

import assert from 'assert';

import { allocateRandomPort } from '../../../adws/core/portAllocator.ts';
import { targetCloneUrl } from '../support/fixtureTargetRepo.ts';
import { realScriptPath } from '../support/harnessOrchestrators.ts';
import { SURFACE_REPO } from '../support/mockForgeProviders.ts';
import { findRealBunx, runThroughHarness } from '../support/subprocessRun.ts';
import type { RegressionWorld } from './world.ts';
import { outputTail } from './feature-1142-cron.ts';

const WEBHOOK_TIMEOUT_MS = 120_000;
const LISTENING_LINE = /Webhook server listening on 0\.0\.0\.0:(\d+)/;
const FAILED_EVENT_LINE = 'Webhook event handler failed';
const REPO_FULL_NAME = `${SURFACE_REPO.owner}/${SURFACE_REPO.repo}`;

export interface ClosedDelivery {
  readonly issueNumber: number;
  readonly label: string;
}

const webhookOutputs = new WeakMap<RegressionWorld, string[]>();

/** The output of every webhook server run of the scenario, in the order they ran. */
export function webhookOutputsOf(world: RegressionWorld): string[] {
  const outputs = webhookOutputs.get(world) ?? [];
  webhookOutputs.set(world, outputs);
  return outputs;
}

export function latestWebhookOutput(world: RegressionWorld): string {
  const outputs = webhookOutputsOf(world);
  assert.ok(outputs.length > 0, 'Expected the webhook server to have received a delivery first');
  return outputs[outputs.length - 1];
}

export function assertWebhookFiled(world: RegressionWorld, filedLine: string, issueNumber: number): void {
  const output = latestWebhookOutput(world);
  assert.ok(output.includes(`${filedLine} #${issueNumber} `), `Expected the webhook server to have logged "${filedLine} #${issueNumber}". Last output:\n${outputTail(output)}`);
}

function escapedForRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The names of the decision passes the server started for the closed issue, read from the line it logs as it starts each. */
export function startedPasses(output: string, issueNumber: number): string[] {
  const started = new RegExp(`Issue #${issueNumber} closed with the \\S+ label — running the (.+) for ${escapedForRegExp(REPO_FULL_NAME)}`, 'g');
  return [...output.matchAll(started)].map((match) => match[1]);
}

function finished(output: string, issueNumber: number, passName: string): boolean {
  return output.includes(`Issue #${issueNumber} closed: the ${passName} for ${REPO_FULL_NAME} has finished`);
}

function cleanedUp(output: string, issueNumber: number): boolean {
  return output.includes(`Issue #${issueNumber} closed: worktrees=`);
}

/** The server starts every pass before it answers, so once the cleanup has logged its line, each started pass has logged its own. */
function handled(output: string, issueNumber: number): boolean {
  if (!cleanedUp(output, issueNumber)) return false;
  return output.includes(FAILED_EVENT_LINE) || startedPasses(output, issueNumber).every((passName) => finished(output, issueNumber, passName));
}

function closedIssuePayload({ issueNumber, label }: ClosedDelivery): Record<string, unknown> {
  return {
    action: 'closed',
    issue: { number: issueNumber, state: 'closed', state_reason: 'completed', labels: [{ name: label }] },
    repository: { full_name: REPO_FULL_NAME, clone_url: targetCloneUrl(SURFACE_REPO.owner, SURFACE_REPO.repo) },
  };
}

/** Fails, so the scenario's cleanup stops the server, unless the server answers that it is processing the closed issue. */
async function postDelivery(listening: Promise<number | null>, delivery: ClosedDelivery): Promise<void> {
  const port = await listening;
  assert.ok(port !== null, 'The webhook server exited before it logged the port it listens on');
  const response = await fetch(`http://127.0.0.1:${port}/webhook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-github-event': 'issues' },
    body: JSON.stringify(closedIssuePayload(delivery)),
  });
  const answer: unknown = await response.json();
  assert.deepStrictEqual(answer, { status: 'processing', issue: delivery.issueNumber }, `Expected the webhook server to answer that it is processing issue #${delivery.issueNumber}`);
}

/** Runs the server until it has handled the delivery, and returns its output, which the scenario keeps. */
export async function deliverIssueClosed(world: RegressionWorld, delivery: ClosedDelivery): Promise<string> {
  assert.ok(world.mockContext, 'mockContext must be initialised in a Before hook');
  const server = world.mockContext.serverUrl;
  let announcePort: (port: number) => void = () => undefined;
  const listening = new Promise<number>((resolve) => {
    announcePort = resolve;
  });
  const watch = (output: string): boolean => {
    const port = LISTENING_LINE.exec(output)?.[1];
    if (port !== undefined) announcePort(Number(port));
    return handled(output, delivery.issueNumber);
  };

  const run = runThroughHarness(
    world,
    {
      command: findRealBunx(),
      args: ['tsx', realScriptPath('adws/triggers/trigger_webhook.ts')],
      timeoutMs: WEBHOOK_TIMEOUT_MS,
      label: 'The webhook server',
      // Present and empty: `dotenv` would fill an absent secret from the checkout's `.env`, and the unsigned delivery would get a 401.
      env: { GH_HOST: server.replace(/^https?:\/\//, ''), GITHUB_API_URL: server, PORT: String(await allocateRandomPort()), GITHUB_WEBHOOK_SECRET: '' },
      stopWhen: watch,
    },
    { recordsExitCode: false },
  );
  const [{ output }] = await Promise.all([run, postDelivery(Promise.race([listening, run.then(() => null)]), delivery)]);
  webhookOutputsOf(world).push(output);
  assert.ok(handled(output, delivery.issueNumber), `The webhook server exited before it had handled the closed issue #${delivery.issueNumber}. Last output:\n${outputTail(output)}`);
  assert.ok(!output.includes(FAILED_EVENT_LINE), `The webhook server failed to handle the closed issue #${delivery.issueNumber}. Last output:\n${outputTail(output)}`);
  return output;
}
