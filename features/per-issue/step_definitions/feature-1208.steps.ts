/**
 * The Claude CLI stub answers the classifier with an Opt-Out, and the real webhook server or cron, run as a child process
 * through the hermetic subprocess harness, starts nothing for the issue unless a classification label wins. The scenarios
 * carry no `@regression` tag, so these hooks set up the mock infrastructure and the harness themselves.
 */

import { After, Before, Given, Then, When } from '@cucumber/cucumber';
import assert from 'assert';
import { writeFileSync } from 'fs';
import { join } from 'path';

import { allocateRandomPort } from '../../../adws/core/portAllocator.ts';
import { getMockServerState } from '../../../test/mocks/github-api-server.ts';
import { STUB_MANIFEST_MARKER } from '../../../test/mocks/stubMarker.ts';
import { setupMockInfrastructure, teardownMockInfrastructure } from '../../../test/mocks/test-harness.ts';
import type { MockContext, RecordedRequest } from '../../../test/mocks/types.ts';
import { outputTail } from '../../regression/step_definitions/feature-1142-cron.ts';
import type { RegressionWorld } from '../../regression/step_definitions/world.ts';
import { runCleanup } from '../../regression/support/cleanup.ts';
import { targetCloneUrl } from '../../regression/support/fixtureTargetRepo.ts';
import { isOrchestratorLaunch, realScriptPath } from '../../regression/support/harnessOrchestrators.ts';
import { describeLaunches, recordedLaunches, settleLaunches } from '../../regression/support/launchRecorder.ts';
import { SURFACE_REPO } from '../../regression/support/mockForgeProviders.ts';
import { claimIssue, createSubprocessHarness, requireHarness } from '../../regression/support/subprocessHarness.ts';
import { findRealBunx, runThroughHarness } from '../../regression/support/subprocessRun.ts';

const WEBHOOK_TIMEOUT_MS = 120_000;
/** Past the cron's grace period. */
const AN_HOUR_MS = 60 * 60 * 1000;
const REPO_FULL_NAME = `${SURFACE_REPO.owner}/${SURFACE_REPO.repo}`;
const LISTENING_LINE = /Webhook server listening on 0\.0\.0\.0:(\d+)/;
const FAILED_EVENT_LINE = 'Webhook event handler failed';
/** The route logs the first after it has written the label, and `spawnDetached` logs the second, so either means the delivery was handled. */
const HANDLED_LINE = /opted out by Classification; nothing spawned|Spawning: bunx /;

Before({ tags: '@adw-1208' }, async function (this: RegressionWorld) {
  this.mockContext = await setupMockInfrastructure();
  this.subprocess = createSubprocessHarness(this);
});

After({ tags: '@adw-1208' }, async function (this: RegressionWorld) {
  await runCleanup(this);
  await teardownMockInfrastructure();
  this.mockContext = null;
  this.subprocess = null;
  this.lastExitCode = -1;
  this.lastOutput = '';
  this.seededIssues = new Set();
  this.matchedLaunch = null;
  this.harnessEnv = {};
  this.cleanup = [];
});

function requireMockContext(world: RegressionWorld): MockContext {
  assert.ok(world.mockContext, 'Expected the @adw-1208 Before hook to have set up the mock infrastructure');
  return world.mockContext;
}

/** Replaces the issue map, so the scenario holds exactly this issue. */
async function openIssue(world: RegressionWorld, issueNumber: number, labels: readonly string[], openedMsAgo: number): Promise<void> {
  const { setState, serverUrl } = requireMockContext(world);
  const openedAt = new Date(Date.now() - openedMsAgo).toISOString();
  await setState({
    issues: {
      [String(issueNumber)]: {
        number: issueNumber,
        title: `Issue ${issueNumber}`,
        state: 'open',
        body: '',
        user: { login: 'test-user' },
        labels: labels.map((name) => ({ name })),
        created_at: openedAt,
        updated_at: openedAt,
      },
    },
  });
  world.seededIssues = new Set([issueNumber]);
  claimIssue(world, issueNumber);
  world.harnessEnv = { ...world.harnessEnv, GH_HOST: serverUrl.replace(/^https?:\/\//, ''), GITHUB_API_URL: serverUrl };
}

Given('issue {int} was opened in the target repository with no label', async function (this: RegressionWorld, issueNumber: number) {
  await openIssue(this, issueNumber, [], 0);
});

Given('issue {int} was opened in the target repository an hour ago with no label', async function (this: RegressionWorld, issueNumber: number) {
  await openIssue(this, issueNumber, [], AN_HOUR_MS);
});

Given('issue {int} was opened in the target repository an hour ago with the label {string}', async function (this: RegressionWorld, issueNumber: number, label: string) {
  await openIssue(this, issueNumber, [label], AN_HOUR_MS);
});

Given('the classifier is set to answer Opt-Out for issue {int}', function (this: RegressionWorld, issueNumber: number) {
  assert.ok(this.seededIssues.has(issueNumber), `Expected issue ${issueNumber} to have been opened first`);
  const harness = requireHarness(this);
  const payloadPath = join(harness.root, `classifier-answer-${issueNumber}.json`);
  writeFileSync(payloadPath, JSON.stringify([{ type: 'text', text: '/opt_out' }]), 'utf-8');
  const manifest = { jsonlPath: payloadPath, edits: [], byCommand: { '/classify_issue': { jsonlPath: payloadPath } } };
  // The classifier agent runs in the ADW checkout and its environment drops every MOCK_* name, so the stub finds this in HOME.
  writeFileSync(join(harness.homeDir, STUB_MANIFEST_MARKER), JSON.stringify(manifest), 'utf-8');
});

async function postIssuesOpened(listening: Promise<number | null>, issueNumber: number): Promise<void> {
  const port = await listening;
  assert.ok(port !== null, 'The webhook server exited before it logged the port it listens on');
  const response = await fetch(`http://127.0.0.1:${port}/webhook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-github-event': 'issues' },
    body: JSON.stringify({
      action: 'opened',
      issue: getMockServerState().issues[String(issueNumber)],
      repository: { full_name: REPO_FULL_NAME, clone_url: targetCloneUrl(SURFACE_REPO.owner, SURFACE_REPO.repo) },
    }),
  });
  assert.deepStrictEqual(await response.json(), { status: 'processing', issue: issueNumber }, `Expected the webhook server to answer that it is processing issue #${issueNumber}`);
}

/** The server answers `processing` before the route runs, so it is stopped only once the route has handled the issue. */
async function deliverIssueOpened(world: RegressionWorld, issueNumber: number): Promise<void> {
  const { recorder } = requireHarness(world);
  let announcePort: (port: number) => void = () => undefined;
  const listening = new Promise<number>((resolve) => {
    announcePort = resolve;
  });
  const handled = (output: string): boolean => {
    const port = LISTENING_LINE.exec(output)?.[1];
    if (port !== undefined) announcePort(Number(port));
    return HANDLED_LINE.test(output) || output.includes(FAILED_EVENT_LINE);
  };

  const run = runThroughHarness(
    world,
    {
      command: findRealBunx(),
      args: ['tsx', realScriptPath('adws/triggers/trigger_webhook.ts')],
      timeoutMs: WEBHOOK_TIMEOUT_MS,
      label: 'The webhook server',
      // Present and empty: dotenv would fill an absent secret from the checkout's `.env`, and the unsigned delivery would get a 401.
      env: { PORT: String(await allocateRandomPort()), GITHUB_WEBHOOK_SECRET: '' },
      stopWhen: handled,
      beforeStop: () => settleLaunches(recorder),
    },
    { recordsExitCode: false },
  );
  const [{ output }] = await Promise.all([run, postIssuesOpened(Promise.race([listening, run.then(() => null)]), issueNumber)]);
  assert.ok(HANDLED_LINE.test(output) && !output.includes(FAILED_EVENT_LINE), `The webhook server did not handle the delivery of issue #${issueNumber}. Last output:\n${outputTail(output)}`);
}

When(
  'the webhook server receives the issues.opened delivery of issue {int} from the target repository',
  { timeout: 150_000 },
  async function (this: RegressionWorld, issueNumber: number) {
    await deliverIssueOpened(this, issueNumber);
  },
);

/** The agent logs this line as it starts, into the output of the trigger that runs it. */
function ranClassifier(output: string, issueNumber: number): boolean {
  return output.includes(`Starting trigger-classifier-${issueNumber} agent...`);
}

Then('issue {int} was sent to the classifier', function (this: RegressionWorld, issueNumber: number) {
  assert.ok(ranClassifier(this.lastOutput, issueNumber), `Expected issue #${issueNumber} to be sent to the classifier. Last output:\n${outputTail(this.lastOutput)}`);
});

Then('issue {int} was not sent to the classifier', function (this: RegressionWorld, issueNumber: number) {
  assert.ok(!ranClassifier(this.lastOutput, issueNumber), `Expected issue #${issueNumber} not to be sent to the classifier. Last output:\n${outputTail(this.lastOutput)}`);
});

/** The server's GitHub writes, which the harness replays against the mock once the server has stopped. */
function postsTo(world: RegressionWorld, path: string): RecordedRequest[] {
  return world.getRecordedRequests().filter((request) => request.method === 'POST' && request.url.endsWith(path));
}

Then('the webhook server applied the label {string} to issue {int}', function (this: RegressionWorld, label: string, issueNumber: number) {
  const applied = postsTo(this, `/issues/${issueNumber}/labels`).flatMap((request) => (JSON.parse(request.body) as { labels: string[] }).labels);
  assert.ok(applied.includes(label), `Expected the webhook server to apply "${label}" to issue #${issueNumber}, but it applied: ${applied.join(', ') || 'nothing'}`);
});

Then('the webhook server posted no comment on issue {int}', function (this: RegressionWorld, issueNumber: number) {
  const comments = postsTo(this, `/issues/${issueNumber}/comments`).map((request) => request.body);
  assert.deepStrictEqual(comments, [], `Expected the webhook server to post no comment on issue #${issueNumber}`);
});

Then('the webhook server launched no orchestrator for issue {int}', function (this: RegressionWorld, issueNumber: number) {
  const { recorder } = requireHarness(this);
  const launched = recordedLaunches(recorder).filter((argv) => isOrchestratorLaunch(argv) && argv.includes(String(issueNumber)));
  assert.deepStrictEqual(launched, [], `Expected no orchestrator for issue #${issueNumber}. Launches: ${describeLaunches(recorder)}`);
});
