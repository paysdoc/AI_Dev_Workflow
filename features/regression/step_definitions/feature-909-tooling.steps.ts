/**
 * Drives `probeClaudeJsonlSchema` in-process against a throwaway schema path, and
 * spawns the real Claude CLI stub (`test/mocks/claude-cli-stub.ts`). Reuses
 * `feature-902.steps.ts`'s `probeStub`/rate-limit-probe/agent-run steps for the
 * cross-detector parity scenarios.
 *
 * NEVER SPAWNS THE REAL CLAUDE CLI — schema-probe scenarios point
 * `CLAUDE_CODE_PATH` at a throwaway script instead.
 */

import { Given, When, Then, Before, After } from '@cucumber/cucumber';
import assert from 'assert';
import { spawnSync } from 'child_process';
import {
  mkdtempSync, readFileSync, writeFileSync, copyFileSync, rmSync, existsSync,
} from 'fs';
import { join, resolve } from 'path';
import { tmpdir } from 'os';

import { probeClaudeJsonlSchema } from '../../../adws/jsonl/schemaProbe.ts';
import { DEFAULT_SCHEMA_PATH } from '../../../adws/jsonl/conformanceCheck.ts';
import { probeStub, resetFeature902ProbeState } from '../../regression/step_definitions/feature-902.steps.ts';

const REPO_ROOT = process.cwd();
const COMMITTED_SCHEMA_PATH = DEFAULT_SCHEMA_PATH;
const STUB_PATH = resolve(REPO_ROOT, 'test/mocks/claude-cli-stub.ts');
const RATE_LIMITED_FIXTURE_PATH = resolve(REPO_ROOT, 'adws/jsonl/fixtures/session-rate-limited.jsonl');

const probeState: {
  scriptDir: string | null;
  recordPath: string | null;
  schemaPath: string | null;
  savedClaudeCodePath: string | undefined;
} = { scriptDir: null, recordPath: null, schemaPath: null, savedClaudeCodePath: undefined };

Before({ tags: '@envelope-conformance' }, function () {
  resetFeature902ProbeState();
});

After({ tags: '@envelope-conformance' }, function () {
  if (probeState.scriptDir) {
    try { rmSync(probeState.scriptDir, { recursive: true, force: true }); } catch { /* best-effort */ }
  }
  if (probeState.scriptDir !== null) {
    if (probeState.savedClaudeCodePath === undefined) {
      delete process.env['CLAUDE_CODE_PATH'];
    } else {
      process.env['CLAUDE_CODE_PATH'] = probeState.savedClaudeCodePath;
    }
  }
  probeState.scriptDir = null;
  probeState.recordPath = null;
  probeState.schemaPath = null;
  probeState.savedClaudeCodePath = undefined;
});

function runStub(env: Record<string, string>): { status: number | null; stdout: string } {
  const result = spawnSync('bun', [STUB_PATH, '--print', '--verbose', '--output-format', 'stream-json', 'ping'], {
    encoding: 'utf-8',
    env: { ...process.env, MOCK_STREAM_DELAY_MS: '0', ...env },
  });
  return { status: result.status, stdout: result.stdout ?? '' };
}

Given('the Claude CLI answers the schema probe with:', function (docString: string) {
  const scriptDir = mkdtempSync(join(tmpdir(), 'adw-909-probe-'));
  const recordPath = join(scriptDir, 'argv.log');
  const scriptPath = join(scriptDir, 'fake-claude.ts');
  const scriptSource = [
    '#!/usr/bin/env bun',
    "import { appendFileSync } from 'fs';",
    `appendFileSync(${JSON.stringify(recordPath)}, JSON.stringify(process.argv.slice(2)) + '\\n');`,
    `process.stdout.write(${JSON.stringify(`${docString.trim()}\n`)});`,
    'process.exit(0);',
  ].join('\n') + '\n';
  writeFileSync(scriptPath, scriptSource, { mode: 0o755 });

  const schemaPath = join(scriptDir, 'schema.json');
  copyFileSync(COMMITTED_SCHEMA_PATH, schemaPath);

  probeState.scriptDir = scriptDir;
  probeState.recordPath = recordPath;
  probeState.schemaPath = schemaPath;
  probeState.savedClaudeCodePath = process.env['CLAUDE_CODE_PATH'];
  process.env['CLAUDE_CODE_PATH'] = scriptPath;
});

When('the schema probe runs', async function () {
  const schemaPath = probeState.schemaPath;
  assert.ok(schemaPath, 'Expected a stubbed Claude CLI to be installed first');
  await probeClaudeJsonlSchema(schemaPath);
});

function lastProbeArgv(): string[] {
  const recordPath = probeState.recordPath;
  assert.ok(recordPath && existsSync(recordPath), 'Expected the schema probe to have invoked the stubbed Claude CLI');
  const lines = readFileSync(recordPath, 'utf-8').trim().split('\n').filter(Boolean);
  return JSON.parse(lines[lines.length - 1]) as string[];
}

Then('the schema probe requested {string} output from the Claude CLI', function (format: string) {
  const argv = lastProbeArgv();
  const idx = argv.indexOf('--output-format');
  assert.ok(idx !== -1, `Expected --output-format among the probe's args: ${JSON.stringify(argv)}`);
  assert.strictEqual(argv[idx + 1], format);
});

Then('the schema probe requested verbose output from the Claude CLI', function () {
  const argv = lastProbeArgv();
  assert.ok(argv.includes('--verbose'), `Expected --verbose among the probe's args: ${JSON.stringify(argv)}`);
});

Given('the Claude CLI answers the rate-limit probe with the committed JSONL fixture captured from a real rate limit', function () {
  const stdout = readFileSync(RATE_LIMITED_FIXTURE_PATH, 'utf-8');
  probeStub.result = { status: 1, stdout, stderr: '' };
});

Given("the Claude CLI answers the rate-limit probe with the Claude CLI stub's rate-limited response", function () {
  const { status, stdout } = runStub({ MOCK_RESPONSE: 'rate-limited' });
  probeStub.result = { status: status ?? 1, stdout, stderr: '' };
});
