/**
 * The scenarios of feature-1147.feature run the real Regression Suite audit command, and the real cron with its decision pass
 * due, against a target repository whose scenario configuration names its Regression Suite. What they did is read from the forge
 * writes the `gh` shadow recorded, the target repository's default branch and their output.
 */

import { Given, Then, When } from '@cucumber/cucumber';
import assert from 'assert';

import type { RegressionWorld } from '../../regression/step_definitions/world.ts';
import { filedIssues, labelsOf, outputTail } from '../../regression/step_definitions/feature-1142-cron.ts';
import {
  addRegressionScenario,
  auditLinesOf,
  commandOutputOf,
  entrySectionOf,
  nameRegressionSuite,
  recordAudit,
  regressionKeyOf,
  runAuditCommand,
  theFiledAudit,
} from './feature-1147-suite.ts';
import {
  OwnerClose,
  assertDefaultBranchUnchanged,
  assertPassRan,
  auditWasClosedByCron,
  closeAuditOnForge,
  decideFiledAudit,
  decidedAuditNumber,
  scenariosToRemove,
  seedOpenAudit,
  theFiledRemovalIssue,
  whatToDo,
} from './feature-1147-decision.ts';

const COMMAND_STEP_TIMEOUT_MS = 180_000;

interface ListedScenario {
  readonly box: '[x]' | '[ ]';
  readonly executionLevel: string;
  readonly coveringUnitTest: string;
  readonly verdict: 'Keep.' | 'Remove.';
}

function assertListed(world: RegressionWorld, scenarioName: string, expected: ListedScenario): void {
  const { number, body } = theFiledAudit(world);
  const key = regressionKeyOf(world, scenarioName);
  const lines = auditLinesOf(body, key);
  assert.strictEqual(lines.length, 1, `Expected audit #${number} to list "${scenarioName}" on one checkbox line, but its body is:\n${body}`);
  assert.ok(lines[0].startsWith(`- ${expected.box} `), `Expected the checkbox of "${scenarioName}" to read ${expected.box}: ${lines[0]}`);
  assert.strictEqual(entrySectionOf(body, key, 'Execution level'), expected.executionLevel);
  assert.strictEqual(entrySectionOf(body, key, 'Covering unit test'), expected.coveringUnitTest);
  const recommendation = entrySectionOf(body, key, 'Recommendation');
  assert.ok(recommendation.startsWith(`${expected.verdict} `), `Expected the recommendation for "${scenarioName}" to open with ${expected.verdict}, but it reads: ${recommendation}`);
}

Given(
  "the target repository's scenario configuration names the regression scenario directory {string} and the Vocabulary Registry {string}",
  function (this: RegressionWorld, directory: string, vocabularyRegistry: string) {
    nameRegressionSuite(this, directory, vocabularyRegistry);
  },
);

Given("the target repository's Regression Suite holds the scenario {string} in {string}", function (this: RegressionWorld, scenarioName: string, featurePath: string) {
  addRegressionScenario(this, scenarioName, featurePath);
});

Given(
  'the audit agent finds that {string} drives the Real Boundary {string}, that no unit test covers it, and recommends keeping it',
  function (this: RegressionWorld, scenarioName: string, boundary: string) {
    recordAudit(this, scenarioName, { boundary, coveringUnitTest: null, recommendation: 'keep', reason: `It drives the ${boundary}; no unit test covers it.` });
  },
);

Given(
  'the audit agent finds that {string} runs in-process, that the unit test {string} covers it, and recommends removing it',
  function (this: RegressionWorld, scenarioName: string, unitTest: string) {
    recordAudit(this, scenarioName, { boundary: null, coveringUnitTest: unitTest, recommendation: 'remove', reason: 'In-process; the unit test asserts it.' });
  },
);

When('the owner runs the Regression Suite audit command for the target repository', { timeout: COMMAND_STEP_TIMEOUT_MS }, async function (this: RegressionWorld) {
  await runAuditCommand(this);
});

Then('the Regression Suite audit command filed exactly one issue in the target repository', function (this: RegressionWorld) {
  const output = commandOutputOf(this);
  assert.strictEqual(this.lastExitCode, 0, `Expected the Regression Suite audit command to exit 0. Last output:\n${outputTail(output)}`);
  const filed = filedIssues(this);
  assert.strictEqual(filed.length, 1, `Expected the command to file exactly one issue, but it filed ${filed.length}: ${filed.map((issue) => issue.title).join(', ') || 'none'}`);
  theFiledAudit(this);
});

Then('that audit issue carries the label {string}', function (this: RegressionWorld, label: string) {
  const { number } = theFiledAudit(this);
  const labels = labelsOf(this, number);
  assert.ok(labels.includes(label), `Expected audit #${number} to carry ${label}, but its labels are: ${labels.join(', ') || 'none'}`);
});

Then(
  'that audit issue lists {string} with a ticked checkbox, as driving the Real Boundary {string}, covered by no unit test and recommended to keep',
  function (this: RegressionWorld, scenarioName: string, boundary: string) {
    assertListed(this, scenarioName, { box: '[x]', executionLevel: `Real Boundary \`${boundary}\``, coveringUnitTest: 'None found.', verdict: 'Keep.' });
  },
);

Then(
  'that audit issue lists {string} with an unticked checkbox, as running in-process, covered by the unit test {string} and recommended to remove',
  function (this: RegressionWorld, scenarioName: string, unitTest: string) {
    assertListed(this, scenarioName, { box: '[ ]', executionLevel: 'In-process', coveringUnitTest: unitTest, verdict: 'Remove.' });
  },
);

Given(
  'the audit agent recommends keeping {string} and {string} and removing {string}',
  function (this: RegressionWorld, firstKept: string, secondKept: string, removed: string) {
    [firstKept, secondKept].forEach((scenarioName) => recordAudit(this, scenarioName, { boundary: null, coveringUnitTest: null, recommendation: 'keep', reason: 'Kept.' }));
    recordAudit(this, removed, { boundary: null, coveringUnitTest: null, recommendation: 'remove', reason: 'Unit-tested.' });
  },
);

When('the owner unticks {string} in the audit issue and closes it as completed', async function (this: RegressionWorld, scenarioName: string) {
  await decideFiledAudit(this, scenarioName, OwnerClose.Completed);
});

Then('the cron filed exactly one chore issue for the audit in the target repository', function (this: RegressionWorld) {
  const issue = theFiledRemovalIssue(this);
  const labels = labelsOf(this, issue.number);
  assert.ok(labels.includes('adw:chore'), `Expected removal issue #${issue.number} to carry adw:chore, but its labels are: ${labels.join(', ') || 'none'}`);
  const link = `Removes: Regression Suite audit #${decidedAuditNumber(this)}`;
  assert.ok(issue.body.split('\n').some((line) => line.trim() === link), `Expected removal issue #${issue.number} to hold the line "${link}", but its body is:\n${issue.body}`);
});

Then('that chore issue names the regression scenarios {string} and {string} for removal', function (this: RegressionWorld, first: string, second: string) {
  const { number, body } = theFiledRemovalIssue(this);
  const listed = scenariosToRemove(body);
  const unnamed = [first, second].map((scenarioName) => regressionKeyOf(this, scenarioName)).filter((key) => !(listed.get(key.featurePath) ?? []).includes(key.scenarioName));
  assert.deepStrictEqual(unnamed, [], `Expected removal issue #${number} to list ${first} and ${second} under their feature files, but its body is:\n${body}`);
});

Then('that chore issue does not name the regression scenario {string}', function (this: RegressionWorld, scenarioName: string) {
  const { number, body } = theFiledRemovalIssue(this);
  assert.ok(!body.includes(scenarioName), `Expected removal issue #${number} not to name "${scenarioName}", but its body is:\n${body}`);
});

Then(
  'that chore issue asks for the step definitions the removal leaves unused to be deleted and for the vocabulary to be pruned to the phrases still in use',
  function (this: RegressionWorld) {
    const { number, body } = theFiledRemovalIssue(this);
    const steps = whatToDo(body);
    assert.match(steps, /Delete the step definitions that no remaining feature file uses/, `Expected removal issue #${number} to ask for the unused step definitions to be deleted:\n${steps}`);
    assert.match(steps, /Prune the Vocabulary Registry[^\n]* to the phrases [^\n]*still use/, `Expected removal issue #${number} to ask for the vocabulary to be pruned to the phrases still in use:\n${steps}`);
  },
);

Given(
  'the audit issue the Regression Suite audit command filed for the target repository {int} days ago is still open, with {string} ticked and {string} unticked',
  async function (this: RegressionWorld, daysAgo: number, ticked: string, unticked: string) {
    await seedOpenAudit(this, daysAgo, ticked, unticked);
  },
);

Then('the cron left the audit issue open', function (this: RegressionWorld) {
  const output = assertPassRan(this);
  assert.ok(!auditWasClosedByCron(this), `Expected the cron to leave Regression Suite audit #${decidedAuditNumber(this)} open. Last output:\n${outputTail(output)}`);
  assert.ok(output.includes('regressionAuditDecisionPass: no Regression Suite audit awaits a decision'), `Expected the decision pass to find no audit to act on. Last output:\n${outputTail(output)}`);
});

Then("the cron left the target repository's default branch unchanged", function (this: RegressionWorld) {
  assertPassRan(this);
  assertDefaultBranchUnchanged(this);
});

When('the owner closes the audit issue as not planned', async function (this: RegressionWorld) {
  await closeAuditOnForge(this, OwnerClose.NotPlanned);
});
