import { When } from '@cucumber/cucumber';
import * as path from 'path';
import assert from 'assert';
import type * as http from 'http';

import { clearClaudeCodePathCache } from '../../../adws/core/environment.ts';
import type { LaunchBoundary } from '../../../adws/core/launchGitContext.ts';
import { writeCronPid } from '../../../adws/triggers/cronProcessGuard.ts';
import { dispatchWebhookEvent } from '../../../adws/triggers/trigger_webhook.ts';
import { bunxBinDir, claudeShadowPath, repoKeyOf, requireBoundary, requireFixture, s, settle } from './feature-932-world.ts';

/** Every launch goes through `bunx`; shadowing it for the whole scenario keeps any orchestrator from starting. */
function shadowBunx(): void {
  process.env['PATH'] = `${bunxBinDir()}${path.delimiter}${s.savedPath ?? ''}`;
}

/** The `@regression` Before runs after this feature's and points CLAUDE_CODE_PATH at the plain stub, so the recorder goes on only at dispatch. */
function shadowClaude(): void {
  process.env['CLAUDE_CODE_PATH'] = claudeShadowPath();
  clearClaudeCodePathCache();
}

function repositoryPayload(boundary: LaunchBoundary): Record<string, unknown> {
  const fullName = repoKeyOf(boundary.repoId);
  return { full_name: fullName, clone_url: `https://example.invalid/${fullName}.git` };
}

/** The issue as the recording tracker holds it, so reading the event and reading the tracker see the same thing. */
function issuePayload(issueNumber: number, labelsInEvent: boolean): Record<string, unknown> {
  const fixture = requireFixture();
  const labels = labelsInEvent ? (fixture.issueLabels.get(issueNumber) ?? []).map((name) => ({ name })) : [];
  return {
    number: issueNumber,
    title: fixture.issueTitles.get(issueNumber) ?? '',
    body: fixture.issueBodies.get(issueNumber) ?? '',
    labels,
  };
}

async function dispatchWebhook(event: string, payload: Record<string, unknown>): Promise<void> {
  const boundary = requireBoundary();
  // ensureCronProcess launches nothing for a repository whose cron is registered as alive.
  const repoKey = repoKeyOf(boundary.repoId);
  writeCronPid(repoKey, process.pid);
  s.registeredCronRepoKeys.add(repoKey);
  shadowBunx();
  shadowClaude();

  const response: { body?: Record<string, unknown> } = {};
  const req = { headers: { 'x-github-event': event } } as unknown as http.IncomingMessage;
  const res = {
    writeHead: () => res,
    end: (body?: string) => { if (body) response.body = JSON.parse(body) as Record<string, unknown>; },
  } as unknown as http.ServerResponse;

  dispatchWebhookEvent(req, res, Buffer.from(JSON.stringify(payload)), () => boundary);

  // An event the webhook ignores (cooldown, auth gate, no boundary) would make every "no run" assertion pass for the wrong reason.
  assert.strictEqual(response.body?.status, 'processing', `Expected the webhook to process the ${event} event, answered ${JSON.stringify(response.body)}`);
  await settle();
}

function dispatchIssueEvent(action: 'opened' | 'closed', issueNumber: number, labelsInEvent: boolean): Promise<void> {
  const boundary = requireBoundary();
  return dispatchWebhook('issues', { action, repository: repositoryPayload(boundary), issue: issuePayload(issueNumber, labelsInEvent) });
}

When('the webhook dispatches the opening of issue {int} from that boundary', function (issueNumber: number) {
  return dispatchIssueEvent('opened', issueNumber, true);
});
