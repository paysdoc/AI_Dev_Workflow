/**
 * Gives the cli-tool workspace a Real Boundary declared in its scenario configuration, and a stand-in scenario runner that runs
 * its scenarios by tag.
 */

import { Given } from '@cucumber/cucumber';
import assert from 'assert';
import { readFileSync } from 'fs';
import { join } from 'path';

import { commitOnDefaultBranch } from '../../regression/support/fixtureTargetRepo.ts';
import { ensureTargetWorkspace, requireHarness } from '../../regression/support/subprocessHarness.ts';
import { stepDefinitionFiles } from '../../regression/step_definitions/feature-1101-content.ts';
import { installStandIn, runByTagCommand } from '../../regression/step_definitions/feature-1101-standin.ts';
import type { RegressionWorld } from '../../regression/step_definitions/world.ts';

const SCENARIOS_FILE = '.adw/scenarios.md';
const COMMANDS_FILE = '.adw/commands.md';
const RUN_BY_TAG_BLOCK = /(## Run Scenarios by Tag\n\n```sh\n)[\s\S]*?(\n```)/;

function withRunByTag(markdown: string, command: string, file: string): string {
  assert.ok(RUN_BY_TAG_BLOCK.test(markdown), `Expected "${file}" of the fixture to hold a fenced "## Run Scenarios by Tag" block`);
  return markdown.replace(RUN_BY_TAG_BLOCK, (_block, head: string, tail: string) => `${head}${command}${tail}`);
}

Given("the target repository's scenario configuration declares the Real Boundary {string}", function (this: RegressionWorld, name: string) {
  const workspace = ensureTargetWorkspace(this);
  const current = readFileSync(join(workspace, SCENARIOS_FILE), 'utf-8');
  const entry = `- \`${name}\` — a real invocation of the tool's command line`;
  const declared = `${current.trimEnd()}\n\n## Real Boundaries\n${entry}\n`;
  commitOnDefaultBranch(workspace, SCENARIOS_FILE, declared, `Declare the Real Boundary ${name}`);
});

Given("the target repository's workspace runs its scenarios by tag with a stand-in that passes every scenario", function (this: RegressionWorld) {
  const harness = requireHarness(this);
  const workspace = ensureTargetWorkspace(this);
  installStandIn(harness);

  const runByTag = runByTagCommand(harness);
  for (const file of [COMMANDS_FILE, SCENARIOS_FILE]) {
    const configured = withRunByTag(readFileSync(join(workspace, file), 'utf-8'), runByTag, file);
    commitOnDefaultBranch(workspace, file, configured, `Run the scenarios by tag with the stand-in (${file})`);
  }
  for (const [path, contents] of Object.entries(stepDefinitionFiles())) commitOnDefaultBranch(workspace, path, contents, `Add ${path}`);
});
