/**
 * Steps of the `@adw-1209` scenarios. A real cron runs one tick against `acme/widgets` behind the subprocess harness,
 * mirroring W10 (`runCronProbe`), whose arguments and cadence pins are private. Every Then reads a runtime artefact: the
 * launches the recorder caught, the runs the LLM extractor's stand-in recorded, or the cron's output.
 */

import { Given, Then, When } from '@cucumber/cucumber';
import assert from 'assert';
import { existsSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';

import { AgentStateManager } from '../../../adws/core/agentState.ts';
import { AGENTS_STATE_DIR } from '../../../adws/core/config.ts';
import { getMockServerState } from '../../../test/mocks/github-api-server.ts';
import { readRuns, writeStandInCli, type InstalledStandIn } from '../../regression/step_definitions/feature-1104-cli.ts';
import type { RegressionWorld } from '../../regression/step_definitions/world.ts';
import { targetCloneUrl } from '../../regression/support/fixtureTargetRepo.ts';
import { isOrchestratorLaunch, realScriptPath } from '../../regression/support/harnessOrchestrators.ts';
import { describeLaunches, recordedLaunches, settleLaunches, waitForLaunch, type LaunchRecorder } from '../../regression/support/launchRecorder.ts';
import { SURFACE_REPO } from '../../regression/support/mockForgeProviders.ts';
import { claimIssue, requireHarness } from '../../regression/support/subprocessHarness.ts';
import { findRealBunx, runThroughHarness } from '../../regression/support/subprocessRun.ts';

/** Older than the cron's grace period, so the cron does not filter the issue out as one a webhook may still be handling. */
const SEEDED_ISSUE_AGE_MS = 60 * 60_000;

const CRON_TIMEOUT_MS = 60_000;
/** How long the cron may take, after it has polled, to log a deferral or launch an orchestrator. */
const DISPATCH_WAIT_MS = 20_000;
const POLL_LINE = /POLL: [^\n]*\n/;
const TICK_FAILED = 'checkAndTrigger: tick failed';
const OUTPUT_TAIL_LINES = 40;

/** A host `.env` that lowers these would let the one tick run the hung detector, the janitor or a sweep against the checkout's shared state. */
const CADENCE_PINS: Readonly<Record<string, string>> = Object.fromEntries(
  [
    'PROBE_INTERVAL_CYCLES',
    'JANITOR_INTERVAL_CYCLES',
    'HUNG_DETECTOR_INTERVAL_CYCLES',
    'PER_ISSUE_SCENARIO_SWEEP_INTERVAL_CYCLES',
    'PROMOTION_DECISION_INTERVAL_CYCLES',
  ].map((variable) => [variable, '1000000']),
);

const llmStandIns = new WeakMap<RegressionWorld, InstalledStandIn>();

function lastLines(output: string): string {
  return output.trim().split('\n').slice(-OUTPUT_TAIL_LINES).join('\n');
}

/** The first issue a scenario seeds replaces the mock server's issues, so its default ones never reach the cron. */
async function seedIssue(world: RegressionWorld, issueNumber: number, label: string, body: string): Promise<void> {
  assert.ok(world.mockContext, 'mockContext must be initialised in a Before hook');
  const anHourAgo = new Date(Date.now() - SEEDED_ISSUE_AGE_MS).toISOString();
  const issue = {
    number: issueNumber,
    title: `Issue ${issueNumber}`,
    state: 'open',
    body,
    user: { login: 'test-user' },
    labels: [{ name: label }],
    created_at: anHourAgo,
    updated_at: anHourAgo,
  };
  const earlier = world.seededIssues.size === 0 ? {} : getMockServerState().issues;
  await world.mockContext.setState({ issues: { ...earlier, [String(issueNumber)]: issue } });
  world.seededIssues.add(issueNumber);
  const { serverUrl } = world.mockContext;
  world.harnessEnv = { ...world.harnessEnv, GH_HOST: serverUrl.replace(/^https?:\/\//, ''), GITHUB_API_URL: serverUrl };
}

Given('the PRD Issue {int} is open in the target repository, labelled {string}', async function (this: RegressionWorld, issueNumber: number, label: string) {
  await seedIssue(this, issueNumber, label, '');
});

Given('issue {int} is open in the target repository, labelled {string}', async function (this: RegressionWorld, issueNumber: number, label: string) {
  await seedIssue(this, issueNumber, label, '');
});

Given(
  'issue {int} is open in the target repository, labelled {string}, with the body:',
  async function (this: RegressionWorld, issueNumber: number, label: string, body: string) {
    await seedIssue(this, issueNumber, label, body);
  },
);

/** `getSafeSubprocessEnv()` passes no `MOCK_*` name to an agent, so the answer is baked into a wrapper around the recording stand-in. */
Given('the LLM dependency extractor reads the PRD Issue {int} as a blocker of every issue it is asked about', function (this: RegressionWorld, prdIssue: number) {
  const recorder = writeStandInCli();
  this.cleanup.push(() => rmSync(recorder.dir, { recursive: true, force: true }));
  const answerPath = join(recorder.dir, 'answer.json');
  writeFileSync(answerPath, JSON.stringify([{ type: 'text', text: `[${prdIssue}]` }]));
  const scriptPath = join(recorder.dir, 'claude-prd-reader.sh');
  writeFileSync(scriptPath, ['#!/bin/sh', `export MOCK_FIXTURE_PATH='${answerPath}'`, `exec '${recorder.scriptPath}' "$@"`, ''].join('\n'), { mode: 0o755 });
  this.claudeCliStandIn = () => scriptPath;
  llmStandIns.set(this, recorder);
});

/** `scanAuthQueue` rewrites every `paused_auth` workflow in the checkout, whatever its repository, and the cron would resume it. */
function assertNoPausedAuthWorkflows(): void {
  const entries = existsSync(AGENTS_STATE_DIR) ? readdirSync(AGENTS_STATE_DIR, { withFileTypes: true }) : [];
  const adwIds = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  const paused = adwIds.filter((adwId) => AgentStateManager.readTopLevelState(adwId)?.workflowStage === 'paused_auth');
  assert.deepStrictEqual(paused, [], `The cron was not run: the checkout holds workflows paused for authentication (${paused.join(', ')}), which it would rewrite and resume`);
}

/** The cron logs a deferral only after its poll line, so the wait for a launch also gives it time to do that. */
async function settleAfterPoll(recorder: LaunchRecorder): Promise<void> {
  await waitForLaunch(recorder, isOrchestratorLaunch, DISPATCH_WAIT_MS);
  await settleLaunches(recorder);
}

When('the cron runs its first tick against the target repository', { timeout: 90_000 }, async function (this: RegressionWorld) {
  const { recorder } = requireHarness(this);
  assertNoPausedAuthWorkflows();
  this.seededIssues.forEach((issue) => claimIssue(this, issue));
  const standIn = this.claudeCliStandIn?.();
  const target = ['--target-repo', `${SURFACE_REPO.owner}/${SURFACE_REPO.repo}`, '--clone-url', targetCloneUrl(SURFACE_REPO.owner, SURFACE_REPO.repo)];

  const { output } = await runThroughHarness(
    this,
    {
      command: findRealBunx(),
      args: ['tsx', realScriptPath('adws/triggers/trigger_cron.ts'), ...target],
      timeoutMs: CRON_TIMEOUT_MS,
      label: 'The cron tick',
      env: { ...CADENCE_PINS, ...(standIn ? { CLAUDE_CODE_PATH: standIn } : {}) },
      stopWhen: (text) => POLL_LINE.test(text) || text.includes(TICK_FAILED),
      beforeStop: () => settleAfterPoll(recorder),
    },
    { recordsExitCode: false },
  );
  assert.ok(POLL_LINE.test(output), `The cron's first tick failed before it polled. Last output:\n${lastLines(output)}`);
});

Then('the cron never asked the LLM dependency extractor', function (this: RegressionWorld) {
  const standIn = llmStandIns.get(this);
  assert.ok(standIn, 'Expected the scenario to install the LLM dependency extractor stand-in');
  const asked = readRuns(standIn).filter(({ command }) => command === '/extract_dependencies');
  assert.deepStrictEqual(asked.map(({ prompt }) => prompt), [], 'Expected the cron never to run /extract_dependencies');
});

/** An orchestrator's issue is the argument after its script path, as `isLaunchOf` reads it. */
function launchedIssue(argv: readonly string[]): string | undefined {
  return argv[argv.findIndex((arg) => arg.endsWith('.tsx')) + 1];
}

Then('the cron launched no orchestrator for issue {int}', function (this: RegressionWorld, issueNumber: number) {
  const { recorder } = requireHarness(this);
  const launches = recordedLaunches(recorder).filter((argv) => isOrchestratorLaunch(argv) && launchedIssue(argv) === String(issueNumber));
  assert.deepStrictEqual(launches, [], `Expected no orchestrator for issue ${issueNumber}. Launches: ${describeLaunches(recorder)}`);
});

Then(
  'the cron deferred issue {int} on its open dependency {int} alone, not on its Parent PRD {int}',
  function (this: RegressionWorld, issueNumber: number, dependency: number, prdIssue: number) {
    const deferral = new RegExp(`Issue #${issueNumber} deferred: open dependencies \\[([^\\]]*)\\]`).exec(this.lastOutput);
    assert.ok(deferral, `Expected the cron to defer issue ${issueNumber} on an open dependency. Last output:\n${lastLines(this.lastOutput)}`);
    assert.strictEqual(deferral[1], String(dependency), `Expected issue ${issueNumber} to be deferred on ${dependency} alone`);
    assert.ok(!this.lastOutput.includes(`Dependency #${prdIssue}:`), `Expected the cron never to check the state of the Parent PRD ${prdIssue}. Last output:\n${lastLines(this.lastOutput)}`);
  },
);
