/**
 * What a scenario gives the target repository's Regression Suite: the scenario configuration that names it and the regression
 * scenarios it holds, plus the title that identifies a Regression Suite audit issue.
 */

import assert from 'assert';
import { readFileSync } from 'fs';
import { basename, join } from 'path';

import type { AuditScenarioKey } from '../../../adws/promotion/regressionAudit.ts';
import { commitOnDefaultBranch } from '../support/fixtureTargetRepo.ts';
import { ensureTargetWorkspace } from '../support/subprocessHarness.ts';
import type { RegressionWorld } from './world.ts';

const SCENARIOS_MD = '.adw/scenarios.md';
export const AUDIT_TITLE = /^Regression Suite audit /;

interface RegressionSuite {
  readonly directory: string;
  /** Feature file → the names of its scenarios, in order. */
  readonly features: Map<string, string[]>;
}

const suites = new WeakMap<RegressionWorld, RegressionSuite>();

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
