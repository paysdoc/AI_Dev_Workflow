/**
 * The When of the in-process feature-1101 scenarios: the merge orchestrator runs once, for real, over the real git repository
 * the Givens built (feature-1100-run.ts).
 */

import { When } from '@cucumber/cucumber';

import { runMergeOrchestrator } from '../../regression/step_definitions/feature-1100-run.ts';
import { assertNamesThe, requireWorkflow } from './feature-1101-world.ts';

When('adwMerge runs for the workflow {string}', { timeout: 180_000 }, async function (adwId: string) {
  const workflow = requireWorkflow();
  assertNamesThe('adwId', workflow.adwId, adwId);
  await runMergeOrchestrator(workflow);
});
