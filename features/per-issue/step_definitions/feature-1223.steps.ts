/**
 * A real webhook server, run as a child process through the hermetic subprocess harness, receives the `issues.closed` delivery
 * of a seeded issue. Every Then reads a runtime artefact: the forge writes and reads the `gh` shadow recorded, the server's
 * output, the launches the recorder caught, or the target workspace on disk. The scenarios carry no `@regression` tag, so these
 * hooks set up the mock infrastructure and the harness themselves.
 */

import { After, Before, Given, Then, When } from '@cucumber/cucumber';
import assert from 'assert';
import { existsSync } from 'fs';
import { join } from 'path';

import { allocateRandomPort } from '../../../adws/core/portAllocator.ts';
import { getMockServerState } from '../../../test/mocks/github-api-server.ts';
import { setupMockInfrastructure, teardownMockInfrastructure } from '../../../test/mocks/test-harness.ts';
import type { RecordedRequest } from '../../../test/mocks/types.ts';
import { outputTail } from '../../regression/step_definitions/feature-1142-cron.ts';
import type { RegressionWorld } from '../../regression/step_definitions/world.ts';
import { runCleanup } from '../../regression/support/cleanup.ts';
import { targetCloneUrl } from '../../regression/support/fixtureTargetRepo.ts';
import { realGit } from '../../regression/support/fixtureWorktree.ts';
import { realScriptPath } from '../../regression/support/harnessOrchestrators.ts';
import { settleLaunches } from '../../regression/support/launchRecorder.ts';
import { SURFACE_REPO } from '../../regression/support/mockForgeProviders.ts';
import { claimIssue, createSubprocessHarness, ensureTargetWorkspace, requireHarness } from '../../regression/support/subprocessHarness.ts';
import { findRealBunx, runThroughHarness } from '../../regression/support/subprocessRun.ts';

const WEBHOOK_TIMEOUT_MS = 120_000;
const REPO_FULL_NAME = `${SURFACE_REPO.owner}/${SURFACE_REPO.repo}`;
const LISTENING_LINE = /Webhook server listening on 0\.0\.0\.0:(\d+)/;
const FAILED_EVENT_LINE = 'Webhook event handler failed';

Before({ tags: '@adw-1223' }, async function (this: RegressionWorld) {
  this.mockContext = await setupMockInfrastructure();
  this.subprocess = createSubprocessHarness(this);
});

After({ tags: '@adw-1223' }, async function (this: RegressionWorld) {
  await runCleanup(this);
  await teardownMockInfrastructure();
  this.mockContext = null;
  this.subprocess = null;
});

interface SeededIssue {
  readonly state: 'open' | 'closed';
  readonly labels: readonly string[];
  readonly body: string;
}

/** The first issue a scenario seeds replaces the mock server's default ones, so none of those reaches the webhook server. */
async function seedIssue(world: RegressionWorld, issueNumber: number, { state, labels, body }: SeededIssue): Promise<void> {
  assert.ok(world.mockContext, 'mockContext must be initialised in a Before hook');
  const now = new Date().toISOString();
  const issue = {
    number: issueNumber,
    title: `Issue ${issueNumber}`,
    state,
    body,
    user: { login: 'test-user' },
    labels: labels.map((name) => ({ name })),
    created_at: now,
    updated_at: now,
  };
  const earlier = world.seededIssues.size === 0 ? {} : getMockServerState().issues;
  await world.mockContext.setState({ issues: { ...earlier, [String(issueNumber)]: issue } });
  world.seededIssues.add(issueNumber);
  const { serverUrl } = world.mockContext;
  world.harnessEnv = { ...world.harnessEnv, GH_HOST: serverUrl.replace(/^https?:\/\//, ''), GITHUB_API_URL: serverUrl };
}

function childBody(parentReference: string): string {
  return ['## Parent PRD', '', parentReference, '', '## What to build', '', 'One slice of the PRD.'].join('\n');
}

Given('the PRD Issue {int} is closed in the target repository, labelled {string}', async function (this: RegressionWorld, issueNumber: number, label: string) {
  await seedIssue(this, issueNumber, { state: 'closed', labels: [label], body: '' });
});

Given('issue {int}, which names {string} under "## Parent PRD", is open in the target repository', async function (this: RegressionWorld, issueNumber: number, reference: string) {
  await seedIssue(this, issueNumber, { state: 'open', labels: [], body: childBody(reference) });
});

Given('issue {int}, which names {string} under "## Parent PRD", is closed in the target repository', async function (this: RegressionWorld, issueNumber: number, reference: string) {
  await seedIssue(this, issueNumber, { state: 'closed', labels: [], body: childBody(reference) });
});

Given('the target repository holds no issue {int}', function (issueNumber: number) {
  assert.strictEqual(getMockServerState().issues[String(issueNumber)], undefined, `Expected the mock server to hold no issue #${issueNumber}`);
});

function worktreeNameOf(issueNumber: number): string {
  return `feature-issue-${issueNumber}-slice`;
}

Given("the target repository's workspace holds a worktree of issue {int}", function (this: RegressionWorld, issueNumber: number) {
  const workspace = ensureTargetWorkspace(this);
  const name = worktreeNameOf(issueNumber);
  realGit(workspace, 'worktree', 'add', '-q', '-b', name, join(workspace, '.worktrees', name));
});

/** The cleanup and the Parent PRD pass run side by side, so the server is stopped only once each has logged how it ended. */
function handled(output: string, issueNumber: number): boolean {
  const passEnded = new RegExp(`Issue #${issueNumber} closed: Parent PRD #\\d+ |${FAILED_EVENT_LINE} .*issue=#${issueNumber}\\]: Failed to fetch issue #\\d+`);
  return output.includes(`Issue #${issueNumber} closed: worktrees=`) && passEnded.test(output);
}

async function postIssueClosed(listening: Promise<number | null>, issueNumber: number): Promise<void> {
  const port = await listening;
  assert.ok(port !== null, 'The webhook server exited before it logged the port it listens on');
  const seeded = getMockServerState().issues[String(issueNumber)] as Record<string, unknown>;
  const response = await fetch(`http://127.0.0.1:${port}/webhook`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-github-event': 'issues' },
    body: JSON.stringify({
      action: 'closed',
      issue: { ...seeded, state: 'closed', state_reason: 'completed' },
      repository: { full_name: REPO_FULL_NAME, clone_url: targetCloneUrl(SURFACE_REPO.owner, SURFACE_REPO.repo) },
    }),
  });
  assert.deepStrictEqual(await response.json(), { status: 'processing', issue: issueNumber }, `Expected the webhook server to answer that it is processing issue #${issueNumber}`);
}

async function deliverIssueClosed(world: RegressionWorld, issueNumber: number): Promise<void> {
  const { recorder } = requireHarness(world);
  let announcePort: (port: number) => void = () => undefined;
  const listening = new Promise<number>((resolve) => {
    announcePort = resolve;
  });
  const watch = (output: string): boolean => {
    const port = LISTENING_LINE.exec(output)?.[1];
    if (port !== undefined) announcePort(Number(port));
    return handled(output, issueNumber);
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
      stopWhen: watch,
      beforeStop: () => settleLaunches(recorder),
    },
    { recordsExitCode: false },
  );
  const [{ output }] = await Promise.all([run, postIssueClosed(Promise.race([listening, run.then(() => null)]), issueNumber)]);
  assert.ok(handled(output, issueNumber), `The webhook server exited before it had handled the closed issue #${issueNumber}. Last output:\n${outputTail(output)}`);
}

When(
  'the webhook server receives the issues.closed delivery of issue {int} from the target repository {string}',
  { timeout: 150_000 },
  async function (this: RegressionWorld, issueNumber: number, repoFullName: string) {
    assert.strictEqual(repoFullName, REPO_FULL_NAME, 'The harness forge holds only this repository');
    ensureTargetWorkspace(this);
    this.seededIssues.forEach((issue) => claimIssue(this, issue));
    await deliverIssueClosed(this, issueNumber);
  },
);

/** The server's forge writes, which the harness replays against the mock once the server has stopped. */
function writesTo(world: RegressionWorld, method: string, path: string): RecordedRequest[] {
  return world.getRecordedRequests().filter((request) => request.method === method && request.url.endsWith(path));
}

function closesOf(world: RegressionWorld, issueNumber: number): string[] {
  return writesTo(world, 'PATCH', `/issues/${issueNumber}`)
    .map((request) => request.body)
    .filter((body) => (JSON.parse(body) as { state?: string }).state === 'closed');
}

function commentsOn(world: RegressionWorld, issueNumber: number): string[] {
  return writesTo(world, 'POST', `/issues/${issueNumber}/comments`).map((request) => (JSON.parse(request.body) as { body: string }).body);
}

Then('the webhook server closed issue {int}', function (this: RegressionWorld, issueNumber: number) {
  assert.strictEqual(closesOf(this, issueNumber).length, 1, `Expected the webhook server to close issue #${issueNumber} once. Last output:\n${outputTail(this.lastOutput)}`);
});

Then('the webhook server posted exactly one comment on issue {int}, a single line naming issue {int}', function (this: RegressionWorld, issueNumber: number, namedIssue: number) {
  const comments = commentsOn(this, issueNumber);
  assert.strictEqual(comments.length, 1, `Expected exactly one comment on issue #${issueNumber}, but the webhook server posted: ${JSON.stringify(comments)}`);
  const [comment] = comments;
  assert.ok(!comment.trim().includes('\n'), `Expected the comment to be a single line, but it is: ${JSON.stringify(comment)}`);
  assert.match(comment, new RegExp(`#${namedIssue}(?!\\d)`));
});

Then('the webhook server fetched issue {int}', function (this: RegressionWorld, issueNumber: number) {
  assert.ok(
    this.issueReads.includes(issueNumber),
    `Expected the webhook server to have fetched issue #${issueNumber}. It read: ${this.issueReads.join(', ') || 'none'}. Last output:\n${outputTail(this.lastOutput)}`,
  );
});

Then('the webhook server neither closed issue {int} nor commented on it', function (this: RegressionWorld, issueNumber: number) {
  assert.deepStrictEqual(closesOf(this, issueNumber), [], `Expected the webhook server not to close issue #${issueNumber}`);
  assert.deepStrictEqual(commentsOn(this, issueNumber), [], `Expected the webhook server to post no comment on issue #${issueNumber}`);
});

Then('the webhook server logged that it could not fetch issue {int}', function (this: RegressionWorld, issueNumber: number) {
  const failure = new RegExp(`${FAILED_EVENT_LINE} .*: Failed to fetch issue #${issueNumber}(?!\\d)`);
  assert.ok(failure.test(this.lastOutput), `Expected the webhook server to log that it could not fetch issue #${issueNumber}. Last output:\n${outputTail(this.lastOutput)}`);
});

Then("the target repository's workspace holds no worktree of issue {int}", function (this: RegressionWorld, issueNumber: number) {
  const workspace = ensureTargetWorkspace(this);
  assert.ok(!existsSync(join(workspace, '.worktrees', worktreeNameOf(issueNumber))), `Expected the worktree directory of issue #${issueNumber} to be gone`);
  const registered = realGit(workspace, 'worktree', 'list', '--porcelain');
  assert.ok(!registered.includes(`-issue-${issueNumber}-`), `Expected git to list no worktree of issue #${issueNumber}, but it lists:\n${registered}`);
});
