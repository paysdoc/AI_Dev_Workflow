/**
 * §1-§3 (cron path) drive `handleRetryDirective` the way `trigger_cron.ts` does, with its
 * `spawnDetached` seam replaced by a recorder — no real orchestrator is ever launched from
 * that path.
 *
 * Comment posts reach `gh issue comment` (GraphQL, not the REST mock's HTTP surface), so this
 * file shadows `gh` on PATH exactly as feature-902-queue.steps.ts does, then replays the
 * recorded `gh issue comment` invocations as real HTTP POSTs against the mock GitHub API so the
 * registered T14/T25/T27 assertions can observe them.
 */

import { Given, When, Then, Before, After, BeforeAll, AfterAll } from '@cucumber/cucumber';
import assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { tmpdir } from 'os';
import { execSync } from 'child_process';
import { fileURLToPath } from 'url';

import type { RegressionWorld } from '../../regression/step_definitions/world.ts';
import { setupMockInfrastructure, teardownMockInfrastructure } from '../../../test/mocks/test-harness.ts';

import { Platform, type RepoIdentifier } from '@paysdoc/devplatform';
import type { LaunchBoundary } from '../../../adws/core/launchGitContext.ts';
import { buildLaunchBoundary } from '../../../adws/core/launchGitContext.ts';
import type { TargetRepoInfo } from '../../../adws/types/issueTypes.ts';
import { buildCronTargetRepoArgs } from '../../../adws/triggers/cronRepoResolver.ts';
import { AGENTS_STATE_DIR } from '../../../adws/core/config.ts';
import { AgentStateManager } from '../../../adws/core/agentState.ts';
import { readPauseQueue, appendToPauseQueue, PAUSE_QUEUE_PATH, type PausedWorkflow } from '../../../adws/core/pauseQueue.ts';
import { handleRetryDirective, buildRetryHandlerDeps } from '../../../adws/triggers/retryHandler.ts';
import { getSpawnLockFilePath } from '../../../adws/triggers/spawnGate.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const AUTH_GATE_PATH = path.join('agents', '.auth_gate');

interface SeededQueueEntry {
  adwId: string;
  worktreePath: string;
  scriptPath: string;
  invocationLogPath: string;
}

interface RecordedLaunch {
  command: string;
  args: string[];
}

const s: {
  boundary: LaunchBoundary | null;
  targetRepoArgs: string[];
  seededComments: Map<number, { body: string }[]>;
  seededQueueEntries: Map<number, SeededQueueEntry>;
  webhookFixtures: Map<number, SeededQueueEntry>;
  recordedLaunches: RecordedLaunch[];
  cronLogs: string[];
  usedAdwIds: Set<string>;
  usedIssueNumbers: Set<number>;
  savedQueueRaw: string | null;
  savedAppEnv: { id: string | undefined; slug: string | undefined; key: string | undefined };
  savedWebhookSecret: string | undefined;
  savedAuthGate: string | null;
  ghLogDir: string;
  ghLogPath: string;
} = {
  boundary: null,
  targetRepoArgs: [],
  seededComments: new Map(),
  seededQueueEntries: new Map(),
  webhookFixtures: new Map(),
  recordedLaunches: [],
  cronLogs: [],
  usedAdwIds: new Set(),
  usedIssueNumbers: new Set(),
  savedQueueRaw: null,
  savedAppEnv: { id: undefined, slug: undefined, key: undefined },
  savedWebhookSecret: undefined,
  savedAuthGate: null,
  ghLogDir: '',
  ghLogPath: '',
};

let ghMockDir: string | null = null;

/** A `gh` shadow mirroring feature-902-queue.steps.ts's — handles `auth token` and `issue comment ... --body-file -`. */
function createGhMockDir(): string {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'adw-908-gh-mock-'));
  const stubPath = path.join(dir, 'gh-stub.ts');
  const stubSource = [
    "import { readFileSync, appendFileSync } from 'fs';",
    '',
    'const args = process.argv.slice(2);',
    "const logPath = process.env['ADW_908_GH_LOG'];",
    '',
    "if (args[0] === 'auth' && args[1] === 'token') {",
    "  process.stdout.write('adw-908-fake-token\\n');",
    '  process.exit(0);',
    '}',
    '',
    "if (args[0] === 'issue' && args[1] === 'comment') {",
    '  const issueNumber = args[2];',
    "  const repoIdx = args.indexOf('--repo');",
    "  const repo = repoIdx !== -1 ? args[repoIdx + 1] : '';",
    "  const bodyFileIdx = args.indexOf('--body-file');",
    `  const body = bodyFileIdx !== -1 && args[bodyFileIdx + 1] === '-' ? readFileSync(0, 'utf-8') : '';`,
    '  if (logPath) {',
    "    appendFileSync(logPath, JSON.stringify({ issueNumber, repo, body }) + '\\n');",
    '  }',
    "  process.stdout.write('https://example.invalid/' + repo + '/issues/' + issueNumber + '#issuecomment-1\\n');",
    '  process.exit(0);',
    '}',
    '',
    'process.exit(0);',
  ].join('\n') + '\n';
  fs.writeFileSync(stubPath, stubSource, 'utf-8');

  const wrapperPath = path.join(dir, 'gh');
  const wrapperSource = ['#!/bin/sh', `exec bun "${stubPath}" "$@"`].join('\n') + '\n';
  fs.writeFileSync(wrapperPath, wrapperSource, { mode: 0o755 });

  return dir;
}

BeforeAll(function () {
  ghMockDir = createGhMockDir();
});

AfterAll(function () {
  if (ghMockDir) {
    try { fs.rmSync(ghMockDir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
  ghMockDir = null;
});

function resetLocalState(): void {
  s.boundary = null;
  s.targetRepoArgs = [];
  s.seededComments = new Map();
  s.seededQueueEntries = new Map();
  s.webhookFixtures = new Map();
  s.recordedLaunches = [];
  s.cronLogs = [];
  s.usedAdwIds = new Set();
  s.usedIssueNumbers = new Set();
}

Before({ tags: '@retry-directive' }, async function (this: RegressionWorld) {
  this.mockContext = await setupMockInfrastructure();

  process.env['PATH'] = `${ghMockDir}:${process.env['PATH'] ?? ''}`;
  s.savedAppEnv = {
    id: process.env['GITHUB_APP_ID'],
    slug: process.env['GITHUB_APP_SLUG'],
    key: process.env['GITHUB_APP_PRIVATE_KEY_PATH'],
  };
  process.env['GITHUB_APP_ID'] = '';
  process.env['GITHUB_APP_SLUG'] = '';
  process.env['GITHUB_APP_PRIVATE_KEY_PATH'] = '';

  // The webhook row posts an unsigned synthetic payload; a real GITHUB_WEBHOOK_SECRET in this
  // host's environment would reject it with 401 before the retry directive is ever reached,
  // turning the row's assertion vacuous.
  s.savedWebhookSecret = process.env['GITHUB_WEBHOOK_SECRET'];
  delete process.env['GITHUB_WEBHOOK_SECRET'];

  s.ghLogDir = fs.mkdtempSync(path.join(tmpdir(), 'adw-908-gh-log-'));
  s.ghLogPath = path.join(s.ghLogDir, 'invocations.log');
  process.env['ADW_908_GH_LOG'] = s.ghLogPath;

  s.savedQueueRaw = fs.existsSync(PAUSE_QUEUE_PATH) ? fs.readFileSync(PAUSE_QUEUE_PATH, 'utf-8') : null;
  fs.rmSync(PAUSE_QUEUE_PATH, { force: true });

  s.savedAuthGate = fs.existsSync(AUTH_GATE_PATH) ? fs.readFileSync(AUTH_GATE_PATH, 'utf-8') : null;
  fs.rmSync(AUTH_GATE_PATH, { force: true });

  resetLocalState();
});

After({ tags: '@retry-directive' }, async function (this: RegressionWorld) {
  for (const seeded of [...s.seededQueueEntries.values(), ...s.webhookFixtures.values()]) {
    try { execSync(`pkill -f ${JSON.stringify(seeded.scriptPath)}`, { stdio: 'ignore' }); } catch { /* nothing to kill */ }
    try { fs.rmSync(seeded.worktreePath, { recursive: true, force: true }); } catch { /* best effort */ }
  }

  for (const adwId of s.usedAdwIds) {
    try { fs.rmSync(path.join(process.cwd(), 'agents', adwId), { recursive: true, force: true }); } catch { /* best effort */ }
    try { fs.rmSync(path.join(process.cwd(), 'agents', 'paused_queue_logs', `${adwId}.resume.log`), { force: true }); } catch { /* best effort */ }
  }

  const lockRepo: RepoIdentifier = { owner: 'acme', repo: 'widgets', platform: Platform.GitHub };
  for (const issueNumber of s.usedIssueNumbers) {
    try { fs.rmSync(getSpawnLockFilePath(lockRepo, issueNumber), { force: true }); } catch { /* best effort */ }
  }

  try { fs.rmSync(path.join(AGENTS_STATE_DIR, 'cron', 'acme_widgets.json'), { force: true }); } catch { /* best effort */ }

  if (s.savedQueueRaw !== null) {
    fs.writeFileSync(PAUSE_QUEUE_PATH, s.savedQueueRaw);
  } else {
    fs.rmSync(PAUSE_QUEUE_PATH, { force: true });
  }

  if (s.savedAuthGate !== null) {
    fs.mkdirSync(path.dirname(AUTH_GATE_PATH), { recursive: true });
    fs.writeFileSync(AUTH_GATE_PATH, s.savedAuthGate);
  } else {
    fs.rmSync(AUTH_GATE_PATH, { force: true });
  }

  process.env['GITHUB_APP_ID'] = s.savedAppEnv.id;
  process.env['GITHUB_APP_SLUG'] = s.savedAppEnv.slug;
  process.env['GITHUB_APP_PRIVATE_KEY_PATH'] = s.savedAppEnv.key;
  if (s.savedWebhookSecret === undefined) delete process.env['GITHUB_WEBHOOK_SECRET'];
  else process.env['GITHUB_WEBHOOK_SECRET'] = s.savedWebhookSecret;
  delete process.env['ADW_908_GH_LOG'];
  if (s.ghLogDir) {
    try { fs.rmSync(s.ghLogDir, { recursive: true, force: true }); } catch { /* best effort */ }
  }

  await teardownMockInfrastructure();
  this.mockContext = null;
  resetLocalState();
});

function writeFixtureOrchestratorScript(worktreePath: string, invocationLogPath: string): string {
  const scriptPath = path.join(worktreePath, 'fixture-orchestrator.ts');
  const source = [
    "import { appendFileSync } from 'fs';",
    `appendFileSync(${JSON.stringify(invocationLogPath)}, JSON.stringify({ argv: process.argv.slice(2), pid: process.pid }) + ${JSON.stringify('\n')});`,
    '// Stays alive past any readiness window; the After hook kills it by script path.',
    'setInterval(() => {}, 60_000);',
  ].join('\n') + '\n';
  fs.writeFileSync(scriptPath, source, 'utf-8');
  return scriptPath;
}

function seedFixture(prefix: string, issueNumber: number): SeededQueueEntry {
  const worktreePath = fs.mkdtempSync(path.join(tmpdir(), `adw-908-${prefix}-${issueNumber}-`));
  const invocationLogPath = path.join(worktreePath, 'invocations.log');
  const scriptPath = writeFixtureOrchestratorScript(worktreePath, invocationLogPath);
  return { adwId: '', worktreePath, scriptPath, invocationLogPath };
}

function countFixtureInvocations(entry: SeededQueueEntry | undefined): number {
  if (!entry || !fs.existsSync(entry.invocationLogPath)) return 0;
  return fs.readFileSync(entry.invocationLogPath, 'utf-8').trim().split('\n').filter(Boolean).length;
}

function launchesForIssue(issueNumber: number): number {
  const fromRecorder = s.recordedLaunches.filter((l) => l.args[2] === String(issueNumber)).length;
  const fromFixture = countFixtureInvocations(s.seededQueueEntries.get(issueNumber));
  return fromRecorder + fromFixture;
}

function recordingSpawnDetached(command: string, args: string[]): void {
  s.recordedLaunches.push({ command, args });
}

function captureConsoleLogsSync(fn: () => void): string[] {
  const original = console.log;
  const lines: string[] = [];
  console.log = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); };
  try {
    fn();
  } finally {
    console.log = original;
  }
  return lines;
}

async function replayGhCommentLog(): Promise<void> {
  if (!fs.existsSync(s.ghLogPath)) return;
  const content = fs.readFileSync(s.ghLogPath, 'utf-8');
  fs.writeFileSync(s.ghLogPath, '');
  const lines = content.split('\n').map((l) => l.trim()).filter(Boolean);
  const serverUrl = process.env['MOCK_GITHUB_API_URL'];
  if (!serverUrl) return;
  for (const line of lines) {
    const parsed = JSON.parse(line) as { issueNumber: string; repo: string; body: string };
    await fetch(`${serverUrl}/repos/${parsed.repo}/issues/${parsed.issueNumber}/comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body: parsed.body }),
    });
  }
}

async function waitBriefly(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 500));
}

Given(
  'the cron is polling the target repository {string} from a host checked out at {string}',
  function (targetRepoFullName: string, _hostFullName: string) {
    const [owner, repo] = targetRepoFullName.split('/');
    const targetRepo: TargetRepoInfo = { owner, repo, cloneUrl: `https://example.invalid/${targetRepoFullName}.git` };
    const repoInfo: RepoIdentifier = { owner, repo, platform: Platform.GitHub };
    s.targetRepoArgs = buildCronTargetRepoArgs(repoInfo, targetRepo, () => null);
    s.boundary = buildLaunchBoundary(targetRepo);
  },
);

Given('the latest ADW workflow comment on issue {int} names adwId {string}', function (issueNumber: number, adwId: string) {
  const comments = s.seededComments.get(issueNumber) ?? [];
  comments.push({ body: `**ADW ID:** \`${adwId}\`` });
  s.seededComments.set(issueNumber, comments);
  s.usedAdwIds.add(adwId);
  s.usedIssueNumbers.add(issueNumber);
});

Given(
  'the top-level state for adwId {string} records issue {int} at workflowStage {string} with orchestrator script {string}',
  function (adwId: string, issueNumber: number, stage: string, script: string) {
    s.usedAdwIds.add(adwId);
    AgentStateManager.writeTopLevelState(adwId, {
      adwId, issueNumber, workflowStage: stage, orchestratorScript: script,
      repoIdentity: { owner: 'acme', repo: 'widgets' },
    });
  },
);

Given('the rate-limit pause queue holds an entry for adwId {string} on issue {int}', function (adwId: string, issueNumber: number) {
  const seeded = seedFixture('queue', issueNumber);
  seeded.adwId = adwId;
  s.seededQueueEntries.set(issueNumber, seeded);

  const entry: PausedWorkflow = {
    adwId,
    issueNumber,
    orchestratorScript: seeded.scriptPath,
    pausedAtPhase: 'build',
    pauseReason: 'rate_limited',
    pausedAt: new Date().toISOString(),
    worktreePath: seeded.worktreePath,
    branchName: `feature-issue-${issueNumber}-${adwId}`,
    extraArgs: ['--target-repo', 'acme/widgets'],
  };
  appendToPauseQueue(entry);
});

When('the cron handles the ## Retry directive on issue {int}', async function (issueNumber: number) {
  assert.ok(s.boundary, 'Expected the Background to have built a launch boundary first');
  const comments = [...(s.seededComments.get(issueNumber) ?? []), { body: '## Retry' }];
  const deps = { ...buildRetryHandlerDeps(s.boundary, s.targetRepoArgs), spawnDetached: recordingSpawnDetached };
  const lines = captureConsoleLogsSync(() => {
    handleRetryDirective(issueNumber, comments, deps);
  });
  s.cronLogs.push(...lines);
  await replayGhCommentLog();
});

Then('no orchestrator was launched for issue {int}', async function (issueNumber: number) {
  await waitBriefly();
  assert.strictEqual(launchesForIssue(issueNumber), 0, `Expected no launch for issue ${issueNumber}, recorded: ${JSON.stringify(s.recordedLaunches)}`);
});

Then('the rate-limit pause queue no longer holds an entry for adwId {string}', function (adwId: string) {
  const entries = readPauseQueue();
  assert.ok(!entries.some((e) => e.adwId === adwId), `Expected no queue entry for adwId ${adwId}`);
});

Then('the rate-limit pause queue still holds the entry for adwId {string}', function (adwId: string) {
  const entries = readPauseQueue();
  assert.ok(entries.some((e) => e.adwId === adwId), `Expected a queue entry for adwId ${adwId}`);
});

Then('the top-level state for adwId {string} records a resume attempt count of {int}', function (adwId: string, expected: number) {
  const state = AgentStateManager.readTopLevelState(adwId);
  assert.ok(state, `Expected top-level state for adwId ${adwId}`);
  assert.strictEqual(state.resumeAttempts, expected);
});
