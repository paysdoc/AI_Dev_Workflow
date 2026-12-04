/**
 * The hooks that bring up, for the @kotlincm-descriptors scenarios, the worlds of the earlier features whose steps they reuse:
 * the upgrade (feature-931), the scenario test phase (feature-992) and the baseline of a real
 * orchestrator process (feature-990). A scenario of the last kind says so in its steps ("a workflow of the ... orchestrator"),
 * and only that kind starts the subprocess harness. A hook that an earlier feature keys on its own tag does not run for these
 * scenarios, so every reset here is safe to run twice.
 */

import { After, Before, type ITestCaseHookParameter } from '@cucumber/cucumber';

import type { RegressionWorld } from '../../regression/step_definitions/world.ts';
import { beginScenario, endScenario } from '../../regression/step_definitions/feature-988-world.ts';
import { disposeToolchain } from '../../regression/step_definitions/feature-992-standins.ts';
import { resetState as resetState992 } from '../../regression/step_definitions/feature-992-world.ts';
import { setUpWorld990, tearDownWorld990 } from './feature-990-world.ts';

const ORCHESTRATOR_WORKFLOW = /^a workflow of the ".+" orchestrator/;

type Pickle = ITestCaseHookParameter['pickle'];

function runsAnOrchestrator(pickle: Pickle): boolean {
  return pickle.steps.some(step => ORCHESTRATOR_WORKFLOW.test(step.text));
}

const OWN_SCENARIOS = '@kotlincm-descriptors';

Before({ tags: OWN_SCENARIOS }, async function (this: RegressionWorld, { pickle }: ITestCaseHookParameter) {
  beginScenario();
  resetState992();
  if (runsAnOrchestrator(pickle)) await setUpWorld990(this);
});

After({ tags: OWN_SCENARIOS }, async function (this: RegressionWorld, { pickle }: ITestCaseHookParameter) {
  if (runsAnOrchestrator(pickle)) await tearDownWorld990(this);
  endScenario();
  disposeToolchain();
  resetState992();
});
