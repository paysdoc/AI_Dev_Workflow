// The surface rows' steps: they run the production phases and orchestrator lifecycle in-process
// (features/regression/support/phaseRun.ts) and read what those runs produced. No step reads a source file.

import { Given, Then, When } from '@cucumber/cucumber';
import assert from 'assert';
import type { ScenarioProofResult } from '../../../adws/phases/scenarioProof.ts';
import { commitFileOnBranch } from '../support/fixtureWorktree.ts';
import { SURFACE_REPO, runSurfacePhase } from '../support/phaseRun.ts';
import type { PhaseOutcome, RegressionWorld } from './world.ts';

function describeEnd({ resolved, error, exitCode }: PhaseOutcome): string {
  if (resolved) return 'resolved';
  if (exitCode !== undefined) return `ended the process with exit code ${exitCode}`;
  return `failed with ${String(error)}`;
}

// A process.exit, the pause and timeout path, is no failure of the phase.
function failedWithError({ resolved, error, exitCode }: PhaseOutcome): boolean {
  return !resolved && error !== undefined && exitCode === undefined;
}

function requireWorktree(world: RegressionWorld, adwId: string): string {
  const worktreePath = world.worktreePaths.get(adwId);
  assert.ok(worktreePath, `No worktree is registered for adwId "${adwId}": G11 must initialise it first`);
  return worktreePath;
}

function requirePhaseOutcome(world: RegressionWorld, phase: string): PhaseOutcome {
  const { phaseOutcome } = world;
  assert.ok(phaseOutcome, 'Expected a phase to have been run first');
  assert.strictEqual(phaseOutcome.phase, phase, `Expected the outcome of the "${phase}" phase, but the phase that ran is "${phaseOutcome.phase}"`);
  return phaseOutcome;
}

function requireScenarioProof(world: RegressionWorld): ScenarioProofResult {
  const { scenarioProofResult } = world;
  assert.ok(scenarioProofResult, 'Expected a phase to have left a scenario proof first');
  return scenarioProofResult;
}

function heldTags({ tagResults }: ScenarioProofResult): string {
  return tagResults.map(({ resolvedTag }) => resolvedTag).join(', ');
}

function commentBodyContains(requestBody: string, text: string): boolean {
  try {
    const { body } = JSON.parse(requestBody) as { body?: unknown };
    return typeof body === 'string' && body.includes(text);
  } catch {
    return false;
  }
}

When(
  'the {string} phase of the {string} orchestrator runs for adwId {string}',
  async function (this: RegressionWorld, phase: string, orchestrator: string, adwId: string) {
    this.phaseOutcome = await runSurfacePhase(this, adwId, orchestrator, phase);
  },
);

Given(
  'the worktree for adwId {string} has the plan for issue {int} committed on its branch',
  function (this: RegressionWorld, adwId: string, issueNumber: number) {
    commitFileOnBranch(
      requireWorktree(this, adwId),
      `specs/issue-${issueNumber}-adw-${adwId}-sdlc_planner-surface-plan.md`,
      `# Implementation Plan: surface plan for issue ${issueNumber}\n\n## Steps\n1. Implement the plan\n`,
      `plan: add the plan for issue ${issueNumber}`,
    );
  },
);

// The fixture's `## Scenario Directory` is features/ and names no per-issue directory; the phases find a scenario by its @adw-<N> tag anywhere in the worktree.
Given(
  'the worktree for adwId {string} has a scenario for issue {int} committed on its branch',
  function (this: RegressionWorld, adwId: string, issueNumber: number) {
    commitFileOnBranch(
      requireWorktree(this, adwId),
      `features/feature-${issueNumber}.feature`,
      [
        `@adw-${issueNumber}`,
        `Feature: Surface scenarios for issue ${issueNumber}`,
        '',
        '  Scenario: The surface fixture answers',
        '    Given the surface fixture is running',
        '    Then the surface fixture answers',
        '',
      ].join('\n'),
      `scenarios: add the scenarios for issue ${issueNumber}`,
    );
  },
);

Given(
  'a pull request {int} for issue {int} is open on the branch {string} with a review comment to address',
  async function (this: RegressionWorld, prNumber: number, issueNumber: number, branch: string) {
    assert.ok(this.mockContext, 'mockContext must be initialised in a Before hook');
    await this.mockContext.setState({
      prs: {
        [String(prNumber)]: {
          number: prNumber,
          title: `Issue ${issueNumber}`,
          body: `Implements #${issueNumber}`,
          state: 'OPEN',
          headRefName: branch,
          baseRefName: 'main',
          url: `https://github.com/${SURFACE_REPO.owner}/${SURFACE_REPO.repo}/pull/${prNumber}`,
        },
      },
      comments: {
        [String(prNumber)]: [
          { id: 1, body: 'Please rename the helper to say what it builds.', user: { login: 'reviewer' }, created_at: new Date(0).toISOString() },
        ],
      },
    });
  },
);

Then('the {string} phase run succeeded', function (this: RegressionWorld, phase: string) {
  const outcome = requirePhaseOutcome(this, phase);
  assert.ok(outcome.resolved, `Expected the "${phase}" phase run to succeed, but it ${describeEnd(outcome)}`);
});

Then('the {string} phase run failed', function (this: RegressionWorld, phase: string) {
  const outcome = requirePhaseOutcome(this, phase);
  assert.ok(failedWithError(outcome), `Expected the "${phase}" phase run to fail with an error, but it ${describeEnd(outcome)}`);
});

Then('the {string} phase run failed with an error that names {string}', function (this: RegressionWorld, phase: string, text: string) {
  const outcome = requirePhaseOutcome(this, phase);
  const expectation = `Expected the "${phase}" phase run to fail with an error that names "${text}", but it`;
  assert.ok(failedWithError(outcome), `${expectation} ${describeEnd(outcome)}`);
  const { error } = outcome;
  const message = error instanceof Error ? error.message : String(error);
  assert.ok(message.includes(text), `${expectation} ${describeEnd(outcome)}`);
});

Then('the scenario proof records a blocker failure for the tag {string}', function (this: RegressionWorld, tag: string) {
  const proof = requireScenarioProof(this);
  const result = proof.tagResults.find(({ resolvedTag }) => resolvedTag === tag);
  const held = proof.tagResults.length > 0 ? `it holds: ${heldTags(proof)}` : 'it ran no tag, as it does when the worktree has no step definitions';
  assert.ok(result, `Expected the scenario proof to hold a result for ${tag}, but ${held}`);
  assert.strictEqual(result.severity, 'blocker', `Expected ${tag} to be a blocker, but its severity is ${result.severity}`);
  assert.strictEqual(result.skipped, false, `Expected ${tag} to have run, but it was skipped`);
  assert.strictEqual(result.passed, false, `Expected ${tag} to have failed, but it passed`);
  assert.ok(proof.hasBlockerFailures, `Expected the scenario proof to record blocker failures for ${tag}, but it records none`);
});

Then(
  'the mock harness recorded zero comment posts on issue {int} containing the text {string}',
  function (this: RegressionWorld, issueNumber: number, text: string) {
    const posts = this.getRecordedRequests().filter(
      (request) => request.method === 'POST' && request.url.includes(`/issues/${issueNumber}/comments`) && commentBodyContains(request.body, text),
    );
    assert.strictEqual(posts.length, 0, `Expected zero comment posts on issue ${issueNumber} containing "${text}", but recorded ${posts.length}`);
  },
);

Then(
  'the mock GitHub API recorded a comment on pull request {int} containing the text {string}',
  function (this: RegressionWorld, prNumber: number, text: string) {
    const posts = this.getRecordedRequests().filter((request) => request.method === 'POST' && request.url.includes(`/issues/${prNumber}/comments`));
    assert.ok(
      posts.some((request) => commentBodyContains(request.body, text)),
      `Expected a comment on pull request ${prNumber} containing "${text}", but recorded ${posts.length} comment post(s) for it`,
    );
  },
);
