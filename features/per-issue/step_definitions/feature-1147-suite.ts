/**
 * What the scenarios of feature-1147.feature give the Regression Suite audit command and read back from it: the target
 * repository's Regression Suite and the scenario configuration that names it, the audit the audit agent answers with, and the
 * audit issue the command filed, read from the forge writes the `gh` shadow recorded.
 *
 * The agent is the Claude CLI stub, programmed by a marker manifest above every worktree the command creates. The stub answers
 * with at most 500 characters of text, so each canned reason is short, and a `boundary` or `coveringUnitTest` that is null is
 * left out, which the audit reads as null. Every other command the stub is asked answers with an error.
 */

import assert from 'assert';
import { readFileSync, writeFileSync } from 'fs';
import { basename, join } from 'path';

import { AUDIT_SCENARIO_KEYING, readAuditScenarios, type AuditScenarioKey } from '../../../adws/promotion/regressionAudit.ts';
import { STUB_MANIFEST_MARKER } from '../../../test/mocks/stubMarker.ts';
import { commitOnDefaultBranch, targetCloneUrl } from '../../regression/support/fixtureTargetRepo.ts';
import { realScriptPath } from '../../regression/support/harnessOrchestrators.ts';
import { SURFACE_REPO } from '../../regression/support/mockForgeProviders.ts';
import { ensureTargetWorkspace, requireHarness } from '../../regression/support/subprocessHarness.ts';
import { findRealBunx, runThroughHarness } from '../../regression/support/subprocessRun.ts';
import type { RegressionWorld } from '../../regression/step_definitions/world.ts';
import { filedIssues, outputTail, type FiledIssue } from '../../regression/step_definitions/feature-1142-cron.ts';

const AUDIT_COMMAND = '/audit_regression_suite';
const STUB_RESULT_LIMIT = 500;
const COMMAND_TIMEOUT_MS = 150_000;
const SCENARIOS_MD = '.adw/scenarios.md';
const FILED_AUDIT = /regressionAudit: filed Regression Suite audit #(\d+) with \d+ scenario\(s\) on \d+ page\(s\)/g;
export const AUDIT_TITLE = /^Regression Suite audit /;

export interface CannedAudit extends AuditScenarioKey {
  readonly boundary: string | null;
  readonly coveringUnitTest: string | null;
  readonly recommendation: 'keep' | 'remove';
  readonly reason: string;
}

export interface FiledAudit extends FiledIssue {
  readonly number: number;
}

interface RegressionSuite {
  readonly directory: string;
  /** Feature file → the names of its scenarios, in order. */
  readonly features: Map<string, string[]>;
}

const suites = new WeakMap<RegressionWorld, RegressionSuite>();
const cannedAudits = new WeakMap<RegressionWorld, CannedAudit[]>();
const commandOutputs = new WeakMap<RegressionWorld, string>();

function requireSuite(world: RegressionWorld): RegressionSuite {
  const suite = suites.get(world);
  assert.ok(suite, "Expected the target repository's scenario configuration to name the regression scenario directory first");
  return suite;
}

/** The configuration the per-issue Given wrote, with the sections appended: the workspace is on the default branch. */
function appendToScenarioConfiguration(world: RegressionWorld, lines: readonly string[], message: string): void {
  const workspace = ensureTargetWorkspace(world);
  const current = readFileSync(join(workspace, SCENARIOS_MD), 'utf-8');
  commitOnDefaultBranch(workspace, SCENARIOS_MD, `${current.trimEnd()}\n\n${lines.join('\n')}\n`, message);
}

export function nameRegressionSuite(world: RegressionWorld, directory: string, vocabularyRegistry: string): void {
  const normalised = directory.replace(/\/+$/, '');
  appendToScenarioConfiguration(world, ['## Regression Scenario Directory', `${normalised}/`, '', '## Vocabulary Registry', vocabularyRegistry], 'Name the Regression Suite and its Vocabulary Registry');
  suites.set(world, { directory: normalised, features: new Map() });
}

function regressionFeatureText(featurePath: string, scenarioNames: readonly string[]): string {
  const scenarios = scenarioNames.flatMap((name) => ['', `  Scenario: ${name}`, '    Given the tool is run']);
  return ['@regression', `Feature: ${basename(featurePath, '.feature')}`, ...scenarios, ''].join('\n');
}

export function addRegressionScenario(world: RegressionWorld, scenarioName: string, featurePath: string): void {
  const suite = requireSuite(world);
  assert.ok(featurePath.startsWith(`${suite.directory}/`), `Expected ${featurePath} to lie in the regression scenario directory ${suite.directory}`);
  const names = [...(suite.features.get(featurePath) ?? []), scenarioName];
  suite.features.set(featurePath, names);
  commitOnDefaultBranch(ensureTargetWorkspace(world), featurePath, regressionFeatureText(featurePath, names), `Add "${scenarioName}" to ${featurePath}`);
}

/** The scenario's key, from the feature file the Given put it in. */
export function regressionKeyOf(world: RegressionWorld, scenarioName: string): AuditScenarioKey {
  const found = [...requireSuite(world).features].find(([, names]) => names.includes(scenarioName));
  assert.ok(found, `Expected the target repository's Regression Suite to hold the scenario "${scenarioName}" first`);
  return { featurePath: found[0], scenarioName };
}

export function recordAudit(world: RegressionWorld, scenarioName: string, finding: Omit<CannedAudit, keyof AuditScenarioKey>): void {
  cannedAudits.set(world, [...(cannedAudits.get(world) ?? []), { ...regressionKeyOf(world, scenarioName), ...finding }]);
}

function answerEntry({ featurePath, scenarioName, boundary, coveringUnitTest, recommendation, reason }: CannedAudit): Record<string, string> {
  return { featurePath, scenarioName, ...(boundary === null ? {} : { boundary }), ...(coveringUnitTest === null ? {} : { coveringUnitTest }), recommendation, reason };
}

/** One audit per scenario of the Regression Suite, which the command gives the agent in one batch. */
function programAuditAgent(world: RegressionWorld): void {
  const harness = requireHarness(world);
  const audits = cannedAudits.get(world) ?? [];
  const unaudited = [...requireSuite(world).features].flatMap(([featurePath, names]) => names.filter((name) => !audits.some((audit) => audit.featurePath === featurePath && audit.scenarioName === name)));
  assert.deepStrictEqual(unaudited, [], 'Expected the audit agent to have been given its finding for every regression scenario first');
  const answer = JSON.stringify(audits.map(answerEntry));
  assert.ok(answer.length <= STUB_RESULT_LIMIT, `The canned audit is ${answer.length} characters, more than the ${STUB_RESULT_LIMIT} the Claude CLI stub answers with`);

  const payloadPath = join(harness.root, 'regression-audit-payload.json');
  writeFileSync(payloadPath, JSON.stringify([{ type: 'text', text: answer }]), 'utf-8');
  const manifest = { jsonlPath: payloadPath, edits: [], response: { kind: 'error' }, byCommand: { [AUDIT_COMMAND]: { jsonlPath: payloadPath } } };
  writeFileSync(join(harness.targetReposDir, STUB_MANIFEST_MARKER), JSON.stringify(manifest), 'utf-8');
}

/** Runs `adwRegressionAudit.tsx` for the target repository as the owner does, through the hermetic subprocess harness. */
export async function runAuditCommand(world: RegressionWorld): Promise<void> {
  assert.ok(world.mockContext, 'mockContext must be initialised in a Before hook');
  ensureTargetWorkspace(world);
  programAuditAgent(world);
  const server = world.mockContext.serverUrl;
  const { output } = await runThroughHarness(
    world,
    {
      command: findRealBunx(),
      args: ['tsx', realScriptPath('adws/adwRegressionAudit.tsx'), '--target-repo', `${SURFACE_REPO.owner}/${SURFACE_REPO.repo}`, '--clone-url', targetCloneUrl(SURFACE_REPO.owner, SURFACE_REPO.repo)],
      timeoutMs: COMMAND_TIMEOUT_MS,
      label: 'The Regression Suite audit command',
      env: { GH_HOST: server.replace(/^https?:\/\//, ''), GITHUB_API_URL: server },
    },
    { recordsExitCode: true },
  );
  commandOutputs.set(world, output);
}

/** The shadow numbers an issue as it files it; the mock it is replayed against does not, so the number is read from the command's line. */
export function theFiledAudit(world: RegressionWorld): FiledAudit {
  const output = commandOutputs.get(world);
  assert.ok(output !== undefined, 'Expected the owner to have run the Regression Suite audit command first');
  const filed = filedIssues(world).filter((issue) => AUDIT_TITLE.test(issue.title));
  const numbers = [...output.matchAll(FILED_AUDIT)].map((match) => Number(match[1]));
  assert.strictEqual(filed.length, 1, `Expected the command to have filed exactly one audit issue, but it filed ${filed.length}. Last output:\n${outputTail(output)}`);
  assert.strictEqual(numbers.length, 1, `Expected the command to have logged filing exactly one audit issue, but it logged ${numbers.length}. Last output:\n${outputTail(output)}`);
  return { ...filed[0], number: numbers[0] };
}

export function commandOutputOf(world: RegressionWorld): string {
  return commandOutputs.get(world) ?? '';
}

/** The checkbox lines keyed by the scenario that also name it. */
export function auditLinesOf(body: string, key: AuditScenarioKey): string[] {
  const keyedBy = (line: string): boolean => readAuditScenarios(line, []).some((reading) => AUDIT_SCENARIO_KEYING.isSame(reading, key));
  return body.split('\n').filter((line) => keyedBy(line) && line.includes(`\`${key.scenarioName}\``));
}

/** The text under the bold section heading of the scenario's entry, from its `### ` heading to the next one. */
export function entrySectionOf(body: string, key: AuditScenarioKey, heading: string): string {
  const lines = body.split('\n');
  const start = lines.findIndex((line) => line.startsWith('### ') && line.includes(`\`${key.scenarioName}\``) && line.includes(`\`${key.featurePath}\``));
  assert.ok(start !== -1, `Expected the audit to hold an entry for "${key.scenarioName}", but its body is:\n${body}`);
  const end = lines.findIndex((line, index) => index > start && line.startsWith('### '));
  const entry = lines.slice(start, end === -1 ? undefined : end);
  const at = entry.indexOf(`**${heading}**`);
  assert.ok(at !== -1, `Expected the entry of "${key.scenarioName}" to hold the section ${heading}, but it reads:\n${entry.join('\n')}`);
  const next = entry.findIndex((line, index) => index > at && /^\*\*[^*]+\*\*$/.test(line));
  return entry.slice(at + 1, next === -1 ? undefined : next).join('\n').trim();
}
