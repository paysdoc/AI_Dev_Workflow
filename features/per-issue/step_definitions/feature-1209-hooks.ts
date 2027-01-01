/**
 * The Regression Suite's hooks build the mock server and the subprocess harness only for `@regression`, which the
 * `@adw-1209` scenarios lack. `not @regression` keeps a scenario that is later promoted from being set up twice.
 */

import { After, Before } from '@cucumber/cucumber';

import { setupMockInfrastructure, teardownMockInfrastructure } from '../../../test/mocks/test-harness.ts';
import type { RegressionWorld } from '../../regression/step_definitions/world.ts';
import { runCleanup } from '../../regression/support/cleanup.ts';
import { createSubprocessHarness } from '../../regression/support/subprocessHarness.ts';

const OWN_SCENARIOS = '@adw-1209 and @subprocess and not @regression';

Before({ tags: OWN_SCENARIOS }, async function (this: RegressionWorld) {
  this.mockContext = await setupMockInfrastructure();
  this.subprocess = createSubprocessHarness(this);
});

After({ tags: OWN_SCENARIOS }, async function (this: RegressionWorld) {
  await runCleanup(this);
  await teardownMockInfrastructure();
});
