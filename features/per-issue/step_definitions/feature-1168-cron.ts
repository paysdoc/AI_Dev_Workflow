/**
 * Runs the real cron over several ticks, with its Per-Issue Sweep, both decision passes and its docs-index sweep due on a
 * cadence, against a target repository whose scenario dry run outlasts the cron's poll interval, and reads from its output what
 * the tick of the first cadence cycle did: the sweep's dry run, the line the sweep logged once the dry run had ended, and what
 * that tick logged after it, up to its own poll.
 */

import assert from 'assert';
import { posix } from 'path';

import { commitOnDefaultBranch } from '../../regression/support/fixtureTargetRepo.ts';
import { ensureTargetWorkspace } from '../../regression/support/subprocessHarness.ts';
import type { RegressionWorld } from '../../regression/step_definitions/world.ts';
import { POLL_LINE, cronOutputsOf, outputTail, runCronWithDue, type CronCadence } from '../../regression/step_definitions/feature-1142-cron.ts';
import { requireTarget } from '../../regression/step_definitions/feature-1142-target.ts';

/**
 * Longer than the cron's 20 s poll interval (`POLL_INTERVAL_MS` in trigger_cron.ts, which does not export it), so the next
 * tick starts while the dry run is still running; and short enough for the sweep to end well before the tick after that,
 * 40 s after its own tick started, from which on the shared cycle counter would read a cadence cycle again.
 */
const DRY_RUN_LOAD_MS = 25_000;
const SLOW_LOAD_FILE = 'slow-load.js';
const DRY_RUN_LINE = 'perIssueScenarioSweep: reading step usage from a cucumber-js dry run in the sweep worktree';
const SWEEP_LINE = 'perIssueScenarioSweep:';
const ON_CADENCE: readonly CronCadence[] = ['PER_ISSUE_SCENARIO_SWEEP_INTERVAL_CYCLES', 'PROMOTION_DECISION_INTERVAL_CYCLES', 'DOCS_INDEX_SWEEP_INTERVAL_CYCLES'];
const PASSES_AFTER_SWEEP: readonly string[] = ['promotionDecisionPass:', 'regressionAuditDecisionPass:', 'docsIndexSweep:'];

interface SweptTick {
  /** What the cron logged while the sweep's dry run was running. */
  readonly duringDryRun: string;
  /** What it logged after the sweep's line on what the dry run found. */
  readonly afterDryRun: string;
}

/** Only the tick of a cadence cycle runs the sweep, whose first line after its dry-run line says what the dry run found. */
function sweptTickOf(output: string): SweptTick | null {
  const dryRunStart = output.indexOf(DRY_RUN_LINE);
  if (dryRunStart === -1) return null;
  const dryRunEnd = dryRunStart + DRY_RUN_LINE.length;
  const found = output.indexOf(SWEEP_LINE, dryRunEnd);
  const foundEnd = found === -1 ? -1 : output.indexOf('\n', found);
  if (foundEnd === -1) return null;
  return { duringDryRun: output.slice(dryRunEnd, found), afterDryRun: output.slice(foundEnd + 1) };
}

function requireSweptTick(output: string): SweptTick {
  const tick = sweptTickOf(output);
  assert.ok(tick, `Expected the cron's Per-Issue Sweep to have run its cucumber-js dry run and logged what it found. Last output:\n${outputTail(output)}`);
  return tick;
}

function untilPoll(output: string): string {
  const poll = output.search(POLL_LINE);
  return poll === -1 ? output : output.slice(0, poll);
}

/** The file defines no step, so the sweep's usage report still finds no step definition unused and the sweep files no issue. */
export function slowDownScenarioDryRun(world: RegressionWorld): void {
  const file = posix.join(requireTarget(world).stepDefinitionDirectory, SLOW_LOAD_FILE);
  const blockOnLoad = `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ${DRY_RUN_LOAD_MS});\n`;
  commitOnDefaultBranch(ensureTargetWorkspace(world), file, blockOnLoad, `Block the load of ${file} for ${DRY_RUN_LOAD_MS} ms`);
}

/**
 * Stops at the poll of the first cadence cycle's tick, the first poll after its sweep's dry run. Fails unless the next tick
 * polled while that dry run was running, and the tick after it had not begun a dry run of its own.
 */
export async function runCronUntilFirstCadenceTickPolled(world: RegressionWorld, cadence: number): Promise<void> {
  const output = await runCronWithDue(world, ON_CADENCE, { dueEvery: cadence, endingTick: (text) => sweptTickOf(text)?.afterDryRun ?? '' });
  const { duringDryRun } = requireSweptTick(output);
  assert.ok(POLL_LINE.test(duringDryRun), `Expected another tick to have polled while the sweep's dry run was running, but none did. Last output:\n${outputTail(output)}`);
  const dryRuns = output.split(DRY_RUN_LINE).length - 1;
  assert.strictEqual(dryRuns, 1, `Expected only the first cadence cycle's tick to have begun a dry run, but ${dryRuns} ticks did. Last output:\n${outputTail(output)}`);
}

export function assertPassesRanAfterSweep(world: RegressionWorld): void {
  const outputs = cronOutputsOf(world);
  const output = outputs[outputs.length - 1] ?? '';
  const restOfTick = untilPoll(requireSweptTick(output).afterDryRun);
  const missing = PASSES_AFTER_SWEEP.filter((line) => !restOfTick.includes(line));
  assert.deepStrictEqual(missing, [], `Expected a line of each pass to follow the sweep in the first cadence cycle's tick, before its poll, but none of ${missing.join(', ')} did. Last output:\n${outputTail(output)}`);
}
