/**
 * The target repository a scenario runs the cron against: the cli-tool workspace, given the scenario configuration and feature
 * files the Givens describe. Every file is committed on `main`, with `origin/main` following it, because the sweep reads a fresh
 * checkout of `origin/main` and nothing else.
 *
 * A cucumber-js target runs the real cucumber-js of this checkout by absolute path, loading its step files as CommonJS through
 * `NODE_PATH`: the target has no `node_modules`, and the `bunx` shadow that leads the cron's `PATH` would record the call and run
 * nothing. `NODE_OPTIONS` is cleared because the cron passes on `--import tsx`, which the target cannot resolve.
 */

import assert from 'assert';
import { basename, posix } from 'path';

import { REPO_ROOT } from '../../../adws/core/environment.ts';
import { commitOnDefaultBranch } from '../support/fixtureTargetRepo.ts';
import { ensureTargetWorkspace } from '../support/subprocessHarness.ts';
import type { RegressionWorld } from './world.ts';

export const CUCUMBER_JS = 'cucumber-js';
const NOMINATION_TAG = '@nominated';
const REGRESSION_DIRECTORY = 'features/regression';
const PER_ISSUE_FEATURE = /(?:^|\/)feature-(\d+)\.feature$/;
const COMMONJS_PACKAGE = `${JSON.stringify({ name: 'fixture-cli-tool', version: '1.0.0', private: true }, null, 2)}\n`;
const NOT_APPLICABLE_COMMANDS: readonly string[] = [
  'Install Dependencies',
  'Run Linter',
  'Type Check',
  'Additional Type Checks',
  'Run Tests',
  'Run Build',
  'Start Dev Server',
  'Run Regression Scenarios',
];

export interface TargetRepository {
  readonly framework: string;
  readonly perIssueDirectory: string;
  readonly stepDefinitionDirectory: string;
  /** Feature file → the text of each step it runs, in order. */
  readonly features: Map<string, string[]>;
  /** Per-Issue Scenario file → the name of its one scenario, which the scenario agent nominated. */
  readonly nominatedScenarios: Map<string, string>;
  /** Per-Issue Scenario file → the Nomination tag on its scenario's own tag line: `@nominated`, or the declined tag. */
  readonly nominationTags: Map<string, string>;
}

const targets = new WeakMap<RegressionWorld, TargetRepository>();

function withoutTrailingSlash(directory: string): string {
  return directory.replace(/\/+$/, '');
}

function issueOfFeature(featurePath: string): number | null {
  const match = PER_ISSUE_FEATURE.exec(featurePath);
  return match ? Number(match[1]) : null;
}

function runByTagCommand(framework: string): string {
  if (framework !== CUCUMBER_JS) return `${framework} --tags=@{tag}`;
  const nodeModules = posix.join(REPO_ROOT, 'node_modules');
  const cli = posix.join(nodeModules, '@cucumber/cucumber/bin/cucumber.js');
  return `NODE_OPTIONS= NODE_PATH='${nodeModules}' '${process.execPath}' '${cli}' --tags "@{tag}"`;
}

function commandsMd(runByTag: string): string {
  const notApplicable = NOT_APPLICABLE_COMMANDS.flatMap((heading) => [`## ${heading}`, 'N/A', '']);
  return ['# Commands', '', '## Package Manager', 'npm', '', ...notApplicable, '## Run Scenarios by Tag', runByTag, ''].join('\n');
}

function scenariosMd(target: TargetRepository, runByTag: string): string {
  const scenarioDirectory = posix.dirname(withoutTrailingSlash(target.perIssueDirectory));
  return [
    '# Scenarios',
    '',
    '## Scenario Directory',
    `${scenarioDirectory}/`,
    '',
    '## Run Scenarios by Tag',
    runByTag,
    '',
    '## Run Regression Scenarios',
    'N/A',
    '',
    '## Per-Issue Scenario Directory',
    target.perIssueDirectory,
    '',
    '## BDD Framework',
    target.framework,
    '',
    '## Step Def Directory',
    target.stepDefinitionDirectory,
    '',
  ].join('\n');
}

/** Cucumber reads its own configuration from the worktree it runs in, which is where the sweep's dry run runs. */
function cucumberConfig(target: TargetRepository): string {
  const perIssue = withoutTrailingSlash(target.perIssueDirectory);
  const paths = [`${perIssue}/**/*.feature`, `${REGRESSION_DIRECTORY}/**/*.feature`];
  const require = [`${withoutTrailingSlash(target.stepDefinitionDirectory)}/**/*.js`, `${perIssue}/step_definitions/**/*.js`];
  return `${JSON.stringify({ default: { paths, require } }, null, 2)}\n`;
}

/** A nominated scenario carries `@nominated` on its own tag line, as the scenario agent writes it, never on the `Feature:` line. */
function scenarioHeader(name: string, issue: number | null, nominatedScenario: string | undefined, nominationTag: string): string[] {
  if (nominatedScenario === undefined) return [`  Scenario: ${name} runs`];
  return [`  @adw-${issue} ${nominationTag}`, `  Scenario: ${nominatedScenario}`];
}

function featureText(featurePath: string, steps: readonly string[], nominatedScenario?: string, nominationTag: string = NOMINATION_TAG): string {
  const issue = issueOfFeature(featurePath);
  const name = basename(featurePath, '.feature');
  const stepLines = steps.map((text, index) => `    ${index === 0 ? 'Given' : 'And'} ${text}`);
  return [issue === null ? '@regression' : `@adw-${issue}`, `Feature: ${name}`, '', ...scenarioHeader(name, issue, nominatedScenario, nominationTag), ...stepLines, ''].join('\n');
}

export function requireTarget(world: RegressionWorld): TargetRepository {
  const target = targets.get(world);
  assert.ok(target, "Expected the target repository's scenario configuration to have been given first");
  return target;
}

function commitFeature(world: RegressionWorld, featurePath: string): void {
  const target = requireTarget(world);
  const text = featureText(featurePath, target.features.get(featurePath) ?? [], target.nominatedScenarios.get(featurePath), target.nominationTags.get(featurePath));
  commitOnDefaultBranch(ensureTargetWorkspace(world), featurePath, text, `Write ${featurePath}`);
}

export function configureTarget(world: RegressionWorld, framework: string, perIssueDirectory: string, stepDefinitionDirectory: string): void {
  const workspace = ensureTargetWorkspace(world);
  const target: TargetRepository = {
    framework,
    perIssueDirectory,
    stepDefinitionDirectory,
    features: new Map(),
    nominatedScenarios: new Map(),
    nominationTags: new Map(),
  };
  targets.set(world, target);

  const runByTag = runByTagCommand(framework);
  commitOnDefaultBranch(workspace, 'package.json', COMMONJS_PACKAGE, 'Load the step definitions as CommonJS');
  commitOnDefaultBranch(workspace, '.adw/commands.md', commandsMd(runByTag), 'Run the scenarios by tag, and no static check');
  commitOnDefaultBranch(workspace, '.adw/scenarios.md', scenariosMd(target, runByTag), 'Name the scenario directories and the BDD framework');
  if (framework === CUCUMBER_JS) commitOnDefaultBranch(workspace, 'cucumber.json', cucumberConfig(target), 'Configure cucumber-js');
}

/** `nominatedScenario`, when given, names the file's one scenario and gives it `nominationTag`, which nominates it by default. */
export function addPerIssueScenario(world: RegressionWorld, featurePath: string, issue: number, nominatedScenario?: string, nominationTag: string = NOMINATION_TAG): void {
  const target = requireTarget(world);
  const directory = withoutTrailingSlash(target.perIssueDirectory);
  assert.ok(featurePath.startsWith(`${directory}/`), `Expected ${featurePath} to lie in the per-issue scenario directory ${directory}`);
  assert.strictEqual(issueOfFeature(featurePath), issue, `Expected ${featurePath} to be the Per-Issue Scenario of issue ${issue}`);
  target.features.set(featurePath, []);
  if (nominatedScenario !== undefined) {
    target.nominatedScenarios.set(featurePath, nominatedScenario);
    target.nominationTags.set(featurePath, nominationTag);
  }
  commitFeature(world, featurePath);
}

export function perIssueFeatureOf(world: RegressionWorld, issue: number): string {
  const featurePath = [...requireTarget(world).features.keys()].find((candidate) => issueOfFeature(candidate) === issue);
  assert.ok(featurePath, `Expected the target repository to hold the Per-Issue Scenario of issue ${issue} first`);
  return featurePath;
}
