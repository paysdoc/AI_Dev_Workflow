import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'url';
import * as fs from 'fs';
import * as path from 'path';
import { regressionAuditSchema } from '../agents/regressionAuditAgent';
import { namesBranch } from '../checkBranchNames';

/**
 * `audit_regression_suite.md` is a prompt, so only its text tells the audit agent how to judge a Regression Suite scenario and in
 * which shape to answer. These tests pin that judgement and the answer the agent's extractor reads.
 */
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const command = fs.readFileSync(path.join(REPO_ROOT, '.claude/commands/audit_regression_suite.md'), 'utf-8');

const FIELDS = ['featurePath', 'scenarioName', 'boundary', 'coveringUnitTest', 'recommendation', 'reason'];

describe('the Regression Suite audit command', () => {
  it('takes the scenarios as a JSON array of featurePath and scenarioName', () => {
    expect(command).toContain('scenarios: $ARGUMENTS');
    expect(command).toContain('JSON array');
    expect(command).toContain('{ "featurePath": "<path>", "scenarioName": "<name>" }');
    expect(command).toContain('checkout of the default branch');
  });

  it('tells the agent to trace the step definitions into the support code', () => {
    expect(command).toContain('read the step definitions behind each of its steps and follow them into the support code they call');
  });

  it('answers null for in-process whatever the boundary tag claims', () => {
    expect(command).toContain('Give `null` when the traced step code runs the code under test inside the test process, whatever its `@boundary-<name>` tag claims.');
    expect(command).toContain('## Real Boundaries');
  });

  it('searches the unit tests for the same assertion', () => {
    expect(command).toContain('search the unit tests for one that asserts the same behaviour as the scenario\'s Then steps');
    expect(command).toContain('`<test file> — <test name>`');
  });

  it('states the remove grounds (in-process with a covering unit test, overlap with a boundary scenario, rot) and the keep rules, including keeping an in-process scenario no unit test covers', () => {
    expect(command).toContain('`remove` when the scenario runs in-process and a unit test asserts the same behaviour.');
    expect(command).toContain('`remove` when another Regression Suite scenario that drives a Real Boundary already guards the same behaviour');
    expect(command).toContain('`remove` when its step definitions rot');
    expect(command).toContain('`keep` when it drives a Real Boundary and guards a behaviour whose breakage would be expensive and that no other regression scenario guards.');
    expect(command).toContain('`keep` an in-process scenario that no unit test covers, and say in the reason that a unit test would replace it.');
  });

  it('uses the rot rubric and overlap check of promote-regression-vocabulary', () => {
    expect(command).toContain('the rot rubric and the overlap check of the `promote-regression-vocabulary` skill');
  });

  it('forbids editing any file', () => {
    expect(command).toContain('Write nothing and edit no file: no feature file, no step definition, no tag and no registry entry.');
  });

  it('answers only with the JSON array of the six fields', () => {
    expect(command).toContain('Respond with only a JSON array');
    expect(command).toContain('in the order the scenarios were given');
    for (const field of FIELDS) expect(command).toContain(`"${field}"`);
    const items = regressionAuditSchema['items'] as { properties: Record<string, unknown> };
    expect(Object.keys(items.properties).sort()).toEqual([...FIELDS].sort());
    expect(command).toContain('headings, checkboxes and HTML comments are not');
  });

  it('names no base branch', () => {
    expect(command.split('\n').filter(namesBranch)).toEqual([]);
  });
});
