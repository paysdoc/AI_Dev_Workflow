/**
 * The phrases of feature-1210.feature that no other step file defines. The Givens put a body on the issue G4 seeded and a PRD Issue
 * beside it in the mock issue tracker. The Thens read what the run left behind: the prompt ADW saved for the plan agent, the file it
 * names in the workflow's worktree, the comment POSTs the mock GitHub API recorded and the issue reads the `gh` shadow recorded. No
 * step reads a source file.
 */

import { Given, Then } from '@cucumber/cucumber';
import assert from 'assert';
import { existsSync, readFileSync } from 'fs';
import { isAbsolute, join, normalize, sep } from 'path';

import { AgentStateManager } from '../../../adws/core/agentState.ts';
import { AGENTS_STATE_DIR } from '../../../adws/core/config.ts';
import { OrchestratorId } from '../../../adws/core/constants.ts';
import { getMockServerState } from '../../../test/mocks/github-api-server.ts';
import type { RecordedRequest } from '../../../test/mocks/types.ts';
import { worktreeOfBranch } from '../../regression/step_definitions/feature-1078.steps.ts';
import { argumentsOf } from '../../regression/step_definitions/feature-995-prompt.ts';
import type { RegressionWorld } from '../../regression/step_definitions/world.ts';
import { requireHarness } from '../../regression/support/subprocessHarness.ts';

const PRD_ISSUE_AGE_MS = 60 * 60 * 1000;
/** `$3` of a planning command: its fourth positional argument. */
const PARENT_PRD_PATH_ARGUMENT = 3;
const PARENT_PRD_WARNING = 'Parent PRD not delivered';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function seededIssue(issueNumber: number): Record<string, unknown> {
  const seeded = getMockServerState().issues[String(issueNumber)];
  assert.ok(isRecord(seeded), `Expected the mock issue tracker to hold issue ${issueNumber}: a Given must seed it first`);
  return seeded;
}

/** G4 replaces the issue map with the one issue it seeds, so an issue put here is merged into the map, not put in its place. */
async function putIssue(world: RegressionWorld, issueNumber: number, issue: Record<string, unknown>): Promise<void> {
  assert.ok(world.mockContext, 'mockContext must be initialised in a Before hook');
  await world.mockContext.setState({ issues: { ...getMockServerState().issues, [String(issueNumber)]: issue } });
}

Given('the body of issue {int} is:', async function (this: RegressionWorld, issueNumber: number, body: string) {
  await putIssue(this, issueNumber, { ...seededIssue(issueNumber), body });
});

Given(
  'the mock issue tracker also holds issue {int}, a closed PRD Issue whose body is:',
  async function (this: RegressionWorld, issueNumber: number, body: string) {
    const closedAt = new Date(Date.now() - PRD_ISSUE_AGE_MS).toISOString();
    await putIssue(this, issueNumber, {
      number: issueNumber,
      title: `PRD ${issueNumber}`,
      state: 'closed',
      body,
      user: { login: 'test-user' },
      labels: [{ name: 'adw:none' }],
      created_at: closedAt,
      updated_at: closedAt,
      closed_at: closedAt,
    });
  },
);

function plannerPrompt(adwId: string): string {
  const promptPath = join(AGENTS_STATE_DIR, adwId, OrchestratorId.Plan, 'plan-agent', 'prompts', 'feature.txt');
  assert.ok(existsSync(promptPath), `Expected ADW to have saved the plan agent's /feature prompt at ${promptPath}`);
  return readFileSync(promptPath, 'utf-8');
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

Then(
  'the plan agent of the workflow for adwId {string} was handed the path of a file in the specs\\/ directory of the workflow\'s worktree, and that file holds the body of issue {int}',
  function (this: RegressionWorld, adwId: string, prdIssueNumber: number) {
    const prompt = plannerPrompt(adwId);
    const handed = argumentsOf(prompt)[PARENT_PRD_PATH_ARGUMENT];
    assert.ok(handed, `Expected the plan agent to be handed a Parent PRD path as its fourth argument, but its prompt is:\n${prompt}`);
    assert.ok(
      !isAbsolute(handed) && normalize(handed).startsWith(`specs${sep}`),
      `Expected a path in the specs/ directory of the worktree, but the plan agent was handed "${handed}"`,
    );

    const file = join(workflowWorktree(this, adwId), handed);
    assert.ok(existsSync(file), `Expected ${file} to exist in the workflow's worktree`);
    assert.strictEqual(readFileSync(file, 'utf-8'), seededIssue(prdIssueNumber)['body']);
  },
);

function commentBodyOf(request: RecordedRequest): string {
  const { body } = JSON.parse(request.body) as { body?: unknown };
  return typeof body === 'string' ? body : '';
}

function parentPrdWarnings(world: RegressionWorld, issueNumber: number): string[] {
  return world
    .getRecordedRequests()
    .filter((request) => request.method === 'POST' && request.url.includes(`/issues/${issueNumber}/comments`))
    .map(commentBodyOf)
    .filter((body) => body.includes(PARENT_PRD_WARNING));
}

function assertWarningCount(world: RegressionWorld, issueNumber: number, expected: number): void {
  const warnings = parentPrdWarnings(world, issueNumber);
  assert.strictEqual(warnings.length, expected, `Expected ${expected} Parent PRD warning(s) on issue ${issueNumber}, but recorded:\n${warnings.join('\n---\n')}`);
}

Then(
  'the workflow posted exactly one comment on issue {int} warning that its Parent PRD was not delivered',
  function (this: RegressionWorld, issueNumber: number) {
    assertWarningCount(this, issueNumber, 1);
  },
);

Then(
  'the workflow posted no comment on issue {int} warning that its Parent PRD was not delivered',
  function (this: RegressionWorld, issueNumber: number) {
    assertWarningCount(this, issueNumber, 0);
  },
);

Then(
  'the workflow fetched no issue other than issue {int} from the mock issue tracker',
  function (this: RegressionWorld, issueNumber: number) {
    const recorded = this.issueReads.join(', ') || 'none';
    // The run reads its own issue, so a record without that read would prove nothing about the others.
    assert.ok(this.issueReads.includes(issueNumber), `Expected a recorded read of issue ${issueNumber}, but recorded: ${recorded}`);
    assert.deepStrictEqual(this.issueReads.filter((read) => read !== issueNumber), [], `Expected no read of another issue, but recorded: ${recorded}`);
  },
);
