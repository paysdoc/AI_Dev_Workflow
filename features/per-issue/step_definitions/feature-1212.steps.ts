/**
 * The phrases of feature-1212.feature that no other step file defines. The Thens read what the run left behind: the prompts ADW saved
 * for the plan and scenario agents, the prompt of every agent as a stand-in Claude CLI recorded it and the file the path names in the
 * workflow's worktree. No step reads a source file.
 */

import { Given, Then } from '@cucumber/cucumber';
import assert from 'assert';
import { existsSync, readFileSync, realpathSync, rmSync } from 'fs';
import { isAbsolute, join, normalize, sep } from 'path';

import { AgentStateManager } from '../../../adws/core/agentState.ts';
import { AGENTS_STATE_DIR } from '../../../adws/core/config.ts';
import { OrchestratorId } from '../../../adws/core/constants.ts';
import { getMockServerState } from '../../../test/mocks/github-api-server.ts';
import { worktreeOfBranch } from '../../regression/step_definitions/feature-1078.steps.ts';
import { readRuns, writeStandInCli, type InstalledStandIn, type StandInRun } from '../../regression/step_definitions/feature-1104-cli.ts';
import { argumentsOf } from '../../regression/step_definitions/feature-995-prompt.ts';
import type { RegressionWorld } from '../../regression/step_definitions/world.ts';
import { requireHarness } from '../../regression/support/subprocessHarness.ts';

/** `$3` of `/feature` and of `/scenario_writer`: their fourth positional argument. */
const PARENT_PRD_PATH_ARGUMENT = 3;

/** Where an SDLC run saves the prompt each of the two agents that receive the Parent PRD path was started with. */
const AGENT_PROMPTS = {
  plan: ['plan-agent', 'feature.txt'],
  scenario: ['scenario-agent', 'scenario_writer.txt'],
} as const;

type RecipientAgent = keyof typeof AGENT_PROMPTS;

/** The commands of the two agents that may receive the path, and of the agents that must have run without it. */
const RECIPIENT_COMMANDS = ['/feature', '/scenario_writer'];
const OTHER_AGENT_COMMANDS = ['/align_plan_scenarios', '/implement-tdd', '/review', '/pull_request'];

const recordings = new WeakMap<RegressionWorld, InstalledStandIn>();

function savedPrompt(adwId: string, agent: RecipientAgent): string {
  const [directory, file] = AGENT_PROMPTS[agent];
  const promptPath = join(AGENTS_STATE_DIR, adwId, OrchestratorId.Sdlc, directory, 'prompts', file);
  assert.ok(existsSync(promptPath), `Expected ADW to have saved the ${agent} agent's prompt at ${promptPath}`);
  return readFileSync(promptPath, 'utf-8');
}

function handedPath(adwId: string, agent: RecipientAgent): string {
  const prompt = savedPrompt(adwId, agent);
  const handed = argumentsOf(prompt)[PARENT_PRD_PATH_ARGUMENT];
  assert.ok(handed, `Expected the ${agent} agent to be handed a Parent PRD path as its fourth argument, but its prompt is:\n${prompt}`);
  return handed;
}

function workflowWorktree(world: RegressionWorld, adwId: string): string {
  const { workspacePath } = requireHarness(world);
  assert.ok(workspacePath, 'Expected the subprocess harness to hold the target workspace the run worked in');
  const branch = AgentStateManager.readTopLevelState(adwId)?.branchName;
  assert.ok(branch, `Expected the state file for adwId "${adwId}" to record a branchName`);
  const worktree = worktreeOfBranch(workspacePath, branch);
  assert.ok(worktree, `Expected the workspace to list a worktree on the branch "${branch}"`);
  return worktree;
}

function assertHoldsBodyOfIssue(world: RegressionWorld, adwId: string, handed: string, prdIssueNumber: number): void {
  assert.ok(
    !isAbsolute(handed) && normalize(handed).startsWith(`specs${sep}`),
    `Expected a path in the specs/ directory of the worktree, but the agent was handed "${handed}"`,
  );
  const file = join(workflowWorktree(world, adwId), handed);
  assert.ok(existsSync(file), `Expected ${file} to exist in the workflow's worktree`);
  const seeded = getMockServerState().issues[String(prdIssueNumber)] as { body?: unknown } | undefined;
  assert.ok(seeded, `Expected the mock issue tracker to hold issue ${prdIssueNumber}`);
  assert.strictEqual(readFileSync(file, 'utf-8'), seeded.body);
}

function recordedRuns(world: RegressionWorld): StandInRun[] {
  const standIn = recordings.get(world);
  assert.ok(standIn, 'Expected a Given to record the prompt of every agent');
  return readRuns(standIn);
}

function describeRuns(runs: readonly StandInRun[]): string {
  return runs.map(({ run, command, cwd }) => `${run}. ${command || '(no command)'} in ${cwd}`).join('\n') || 'none';
}

Given('the prompt of every agent the workflow starts is recorded', function (this: RegressionWorld) {
  const standIn = writeStandInCli();
  this.cleanup.push(() => rmSync(standIn.dir, { recursive: true, force: true }));
  this.claudeCliStandIn = () => standIn.scriptPath;
  recordings.set(this, standIn);
});

Then(
  'the alignment agent, the build agent, the review agent and the pull request agent of the workflow for adwId {string} ran',
  function (this: RegressionWorld, adwId: string) {
    const worktree = realpathSync(workflowWorktree(this, adwId));
    const runs = recordedRuns(this);
    const ran = runs.filter(({ cwd }) => cwd === worktree).map(({ command }) => command);
    assert.deepStrictEqual(
      OTHER_AGENT_COMMANDS.filter((command) => !ran.includes(command)),
      [],
      `Expected every one of these agents to have run in ${worktree}. Recorded runs:\n${describeRuns(runs)}`,
    );
  },
);

Then(
  'the plan agent and the scenario agent were the only agents of the workflow for adwId {string} handed the path of the file that holds the body of issue {int}',
  function (this: RegressionWorld, adwId: string, prdIssueNumber: number) {
    const handed = handedPath(adwId, 'scenario');
    assertHoldsBodyOfIssue(this, adwId, handed, prdIssueNumber);
    const runs = recordedRuns(this);
    const recipients = new Set(runs.filter(({ prompt }) => prompt.includes(handed)).map(({ command }) => command));
    assert.deepStrictEqual(
      [...recipients].sort(),
      RECIPIENT_COMMANDS,
      `Expected only the plan and scenario agents to be handed "${handed}". Recorded runs:\n${describeRuns(runs)}`,
    );
  },
);

Then(
  'the scenario agent of the workflow for adwId {string} was handed the path of a file in the specs\\/ directory of the workflow\'s worktree, and that file holds the body of issue {int}',
  function (this: RegressionWorld, adwId: string, prdIssueNumber: number) {
    assertHoldsBodyOfIssue(this, adwId, handedPath(adwId, 'scenario'), prdIssueNumber);
  },
);

Then(
  'the plan agent and the scenario agent of the workflow for adwId {string} were handed the same Parent PRD path',
  function (this: RegressionWorld, adwId: string) {
    assert.strictEqual(handedPath(adwId, 'scenario'), handedPath(adwId, 'plan'));
  },
);

Then('the scenario agent of the workflow for adwId {string} ran and was handed no Parent PRD path', function (adwId: string) {
  const prompt = savedPrompt(adwId, 'scenario');
  // The argument is passed empty, never left out, so a missing one is a failure too.
  assert.strictEqual(argumentsOf(prompt)[PARENT_PRD_PATH_ARGUMENT], '', `Expected the scenario agent to be handed an empty Parent PRD path, but its prompt is:\n${prompt}`);
});

Then('the workflow fetched issue {int} from the mock issue tracker exactly once', function (this: RegressionWorld, issueNumber: number) {
  const reads = this.issueReads.filter((read) => read === issueNumber);
  assert.strictEqual(reads.length, 1, `Expected one read of issue ${issueNumber}, but recorded: ${this.issueReads.join(', ') || 'none'}`);
});
