import * as path from 'path';
import { parseScenariosMd, readScenariosMd } from '../core/projectConfig.ts';
import { resolveScenarioDirectories } from '../core/scenarioDirectories.ts';
import { readFeatureFiles } from '../proof/featureFileReader.ts';
import type { FeatureFileSource } from '../proof/featureScenarioIndex.ts';

/**
 * Reads the Regression Suite: the directory that the checkout's own `.adw/scenarios.md` declares under
 * `## Regression Scenario Directory`, `features/regression` when it declares none.
 *
 * @param checkoutPath - A checkout of the default branch.
 * @returns Each `.feature` file below that directory with its repo-relative POSIX path, sorted by path (the reader sorts, and one
 *   shared prefix keeps that order); [] without the directory.
 */
export function readRegressionScenarioFiles(checkoutPath: string): readonly FeatureFileSource[] {
  const directory = resolveScenarioDirectories(parseScenariosMd(readScenariosMd(checkoutPath))).regression;
  return readFeatureFiles(path.resolve(checkoutPath, directory)).map((file) => ({ ...file, path: path.posix.join(directory, file.path) }));
}
