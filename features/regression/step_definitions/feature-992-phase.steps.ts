/**
 * Phase scenarios of feature-992. Each runs the real `executeScenarioTestPhase` over the throwaway worktree of feature-929's
 * workflow, whose ".adw/" the scenario's steps describe (the declared application type, the dev server, the scenario command).
 * The scenario test phase finds the stand-in `npm` and `npx` first on `PATH` (see feature-992-standins.ts).
 */

import { Given, When, Then } from '@cucumber/cucumber';
import assert from 'assert';

import { RunnerMode } from '../../../adws/core/applicationType.ts';
import { allocateRandomPort } from '../../../adws/core/portAllocator.ts';
import { loadProjectConfig } from '../../../adws/core/projectConfig.ts';
import { declaredApplicationProfile } from '../../../adws/phases/applicationTypeGate.ts';
import { executeScenarioTestPhase } from '../../../adws/phases/scenarioTestPhase.ts';
import type { RegressionWorld } from '../../regression/step_definitions/world.ts';
import { lastStandInDeviceHost, standInDeviceHost } from '../support/standInDevices.ts';

import { createWorkflow, type Workflow929 } from './feature-929-workflow.ts';
import { s as workflowWorld } from './feature-988-world.ts';
import { assertProjectMdFile } from './feature-991-project-md.ts';
import { COMMANDS_MD, freshAdwFiles, setStartDevServer, writeAdwFiles, type AdwFiles } from './feature-992-adw-files.ts';
import { trappingExit } from './feature-992-exit.ts';
import { devServerCommand, standIns, toolchain, withRealToolchain, withStandInsOnPath, writeStandIns } from './feature-992-standins.ts';
import { requireProof, requireWorkflow, s } from './feature-992-world.ts';
import { writeStandInScenario, writeWebProject } from './feature-992-worktree.ts';

const TARGET_REPOSITORY = 'adw-fixture/void-992';
const PHASE_TIMEOUT_MS = 300_000;

export function requireAdwFiles(): AdwFiles {
  assert.ok(s.adwFiles, 'Expected a workflow whose ".adw/" the scenario describes to have been set up first');
  return s.adwFiles;
}

function assertFile(actual: string, expected: string): void {
  assert.strictEqual(actual, expected, `The scenarios describe the repository's "${expected}"`);
}

/** Points the workflow's configuration at what its worktree now holds, as `initializeWorkflow` does when a workflow starts. */
export async function prepareWorkflow(workflow: Workflow929): Promise<void> {
  if (s.adwFiles) writeAdwFiles(workflow.worktreePath, s.adwFiles);
  const projectConfig = loadProjectConfig(workflow.worktreePath);
  const applicationProfile = declaredApplicationProfile(projectConfig);
  assert.ok(applicationProfile, `The worktree's ".adw/project.md" declares no application type ADW knows: ${JSON.stringify(projectConfig.applicationType)}`);
  s.port = await allocateRandomPort();
  workflow.config.projectConfig = projectConfig;
  workflow.config.applicationProfile = applicationProfile;
  workflow.config.applicationUrl = `http://localhost:${s.port}`;
}

Given("a workflow for issue {int} whose worktree's {string} declares the application type {string}", function (issueNumber: number, file: string, applicationType: string) {
  assertProjectMdFile(file);
  const workflow = createWorkflow(issueNumber, TARGET_REPOSITORY);
  workflowWorld.workflow = workflow;
  s.adwFiles = freshAdwFiles(applicationType);
  // A repository whose scenarios run on ADW's Playwright project holds that project, as `adw_init` leaves it.
  if (declaredApplicationProfile({ applicationType })?.runnerMode === RunnerMode.AdwPlaywright) writeWebProject(workflow.worktreePath);
});

Given("the worktree's {string} starts a dev server that answers on its health check path", function (file: string) {
  assertFile(file, COMMANDS_MD);
  setStartDevServer(requireAdwFiles(), devServerCommand(), toolchain.behaviour.devServer.healthPath);
  s.devServerLog = standIns().serverLog;
});

Given(
  'the worktree holds a feature tagged {string} in {string} and steps for it in {string}',
  function (tag: string, featureDirectory: string, stepDirectory: string) {
    writeStandInScenario(requireWorkflow().worktreePath, featureDirectory, stepDirectory, tag);
  },
);

function assertStandIn(program: string): void {
  assert.strictEqual(program, 'npx', 'The scenarios stand in for "npx": it is what the run command of ADW\'s Playwright project runs');
}

Given('{string} is a stand-in that records each run, exits 0, and writes a JUnit report in which one scenario fails', function (program: string) {
  assertStandIn(program);
  const failingTag = `adw-${requireWorkflow().issueNumber}`;
  toolchain.behaviour = { ...toolchain.behaviour, failingTags: [failingTag], playwrightExitCode: 0 };
});

/**
 * The scenario test phase over the workflow's worktree, with the `npm` and `npx` the scenario asked for: the stand-ins, or the
 * real ones. A repository with platforms gets its devices from the stand-in device tools the scenario installed, or from new
 * ones when it installed none, so that no run reaches a real SDK. A phase that parks the workflow runs the real park, with
 * `process.exit` trapped: the state and the comment are written, and the trapped exit throws `TrappedExit`.
 */
export async function runScenarioTestPhase(workflow: Workflow929): ReturnType<typeof executeScenarioTestPhase> {
  await prepareWorkflow(workflow);
  const { withDevices } = lastStandInDeviceHost() ?? standInDeviceHost();
  const run = (): ReturnType<typeof executeScenarioTestPhase> => trappingExit(() => executeScenarioTestPhase(workflow.config, { withDevices }));
  return toolchain.real ? withRealToolchain(run) : withStandInsOnPath(writeStandIns(), run);
}

When("the workflow's scenario test phase runs", { timeout: PHASE_TIMEOUT_MS }, async function (this: RegressionWorld) {
  const { scenarioProof } = await runScenarioTestPhase(requireWorkflow());
  this.scenarioProofResult = scenarioProof;
});

Then('the scenario proof records the tag {string} as passed', function (this: RegressionWorld, tag: string) {
  const proof = requireProof(this);
  const result = proof.tagResults.find(({ resolvedTag }) => resolvedTag === tag);
  assert.ok(result, `Expected the scenario proof to have run the tag "${tag}", but it ran: ${proof.tagResults.map(({ resolvedTag }) => resolvedTag).join(', ')}`);
  assert.ok(result.passed && !result.skipped, `Expected "${tag}" to pass, but it did not (exit code ${result.exitCode}). Output:\n${result.output}`);
});
