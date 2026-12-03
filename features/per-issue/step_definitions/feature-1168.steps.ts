/**
 * The scenario of feature-1168.feature runs the real cron over several ticks, with its Per-Issue Sweep, both decision passes and
 * its docs-index sweep due on a cadence, against a target repository whose scenario dry run outlasts the cron's poll interval.
 * What the tick of the first cadence cycle did is read from the cron's output and from the forge writes the `gh` shadow recorded.
 */

import { Given, Then, When } from '@cucumber/cucumber';

import type { RegressionWorld } from '../../regression/step_definitions/world.ts';
import { OwnerClose, closeAuditOnForge, seedOpenAudit } from './feature-1147-decision.ts';
import { assertPassesRanAfterSweep, runCronUntilFirstCadenceTickPolled, slowDownScenarioDryRun } from './feature-1168-cron.ts';

const CRON_STEP_TIMEOUT_MS = 180_000;
/** The audit decision pass acts on an audit the owner closed, however long ago the command filed it. */
const AUDIT_FILED_DAYS_AGO = 1;

Given(
  'the owner closed as completed the audit issue the Regression Suite audit command filed for the target repository, with {string} ticked and {string} unticked',
  async function (this: RegressionWorld, ticked: string, unticked: string) {
    await seedOpenAudit(this, AUDIT_FILED_DAYS_AGO, ticked, unticked);
    await closeAuditOnForge(this, OwnerClose.Completed);
  },
);

Given("the target repository's scenario dry run, which the cron's Per-Issue Sweep runs, takes longer than the cron's poll interval", function (this: RegressionWorld) {
  slowDownScenarioDryRun(this);
});

When(
  'the cron runs with its Per-Issue Sweep, both decision passes and its docs-index sweep on a cadence of {int} cycles, until the tick of its first cadence cycle has finished',
  { timeout: CRON_STEP_TIMEOUT_MS },
  async function (this: RegressionWorld, cadence: number) {
    await runCronUntilFirstCadenceTickPolled(this, cadence);
  },
);

Then(
  'the Promotion Proposal decision pass, the Regression Suite audit decision pass and the docs-index sweep each ran in that tick after its Per-Issue Sweep had finished',
  function (this: RegressionWorld) {
    assertPassesRanAfterSweep(this);
  },
);
