/**
 * What the scenarios of feature-1147.feature give the cron's decision pass and read back from it: the audit issue the owner
 * decided, or left open, put on the mock forge as the command files one; the removal chore the pass filed, read from the forge
 * writes the `gh` shadow recorded; and the target repository's default branch, which the pass must leave as it is.
 */

import assert from 'assert';

import { AuditRecommendation, buildRegressionAudit, type ScenarioAudit } from '../../../adws/promotion/regressionAudit.ts';
import { getMockServerState } from '../../../test/mocks/github-api-server.ts';
import type { RecordedRequest } from '../../../test/mocks/types.ts';
import { DEFAULT_BRANCH } from '../../regression/support/fixtureTargetRepo.ts';
import { realGit } from '../../regression/support/fixtureWorktree.ts';
import { SURFACE_REPO } from '../../regression/support/mockForgeProviders.ts';
import { ensureTargetWorkspace } from '../../regression/support/subprocessHarness.ts';
import type { RegressionWorld } from '../../regression/step_definitions/world.ts';
import { cronOutputsOf, filedIssues, labelsOf, outputTail, type FiledIssue } from '../../regression/step_definitions/feature-1142-cron.ts';
import { AUDIT_TITLE, auditLinesOf, regressionKeyOf, theFiledAudit } from './feature-1147-suite.ts';
import { webhookOutputsOf } from '../../regression/step_definitions/feature-1173-webhook.ts';

const DAY_MS = 86_400_000;
const SEEDED_AUDIT_NUMBER = 114_799;
export const PASS_LOG = 'regressionAuditDecisionPass:';
const REMOVAL_TITLE = /^chore: remove /;
const FILED_REMOVAL = /regressionAuditDecisionPass: filed audit removal issue #(\d+) for Regression Suite audit #(\d+) with \d+ scenario\(s\)/g;
const REPO_PATH = `/repos/${SURFACE_REPO.owner}/${SURFACE_REPO.repo}`;

/** The close reason as the forge's REST API names it. */
export enum OwnerClose {
  Completed = 'completed',
  NotPlanned = 'not_planned',
}

export interface FiledRemovalIssue extends FiledIssue {
  readonly number: number;
}

interface DecidedAudit {
  readonly number: number;
  /** The default branch's commit when the audit was put on the forge. */
  readonly defaultBranchHead: string;
}

const decidedAudits = new WeakMap<RegressionWorld, DecidedAudit>();

function defaultBranchHead(world: RegressionWorld): string {
  return realGit(ensureTargetWorkspace(world), 'rev-parse', DEFAULT_BRANCH);
}

function closeFields(closedAs: OwnerClose | null): Record<string, string> {
  if (closedAs === null) return { state: 'open' };
  return { state: 'closed', state_reason: closedAs, closed_at: new Date().toISOString() };
}

/** The audit as the forge holds it, as the only issue there, so the cron's poll finds nothing else to start a workflow for. */
async function putAuditOnForge(world: RegressionWorld, issue: Record<string, unknown> & { number: number }): Promise<void> {
  assert.ok(world.mockContext, 'mockContext must be initialised in a Before hook');
  await world.mockContext.setState({ issues: { [String(issue.number)]: issue } });
  decidedAudits.set(world, { number: issue.number, defaultBranchHead: defaultBranchHead(world) });
}

/** The mock keeps no issue the shadow filed, so the audit the command filed is put there as the owner left it. */
export async function decideFiledAudit(world: RegressionWorld, unticked: string, closedAs: OwnerClose): Promise<void> {
  const audit = theFiledAudit(world);
  const key = regressionKeyOf(world, unticked);
  const line = auditLinesOf(audit.body, key)[0];
  assert.ok(line?.startsWith('- [x] '), `Expected audit #${audit.number} to list "${unticked}" ticked, but its body is:\n${audit.body}`);
  const body = audit.body.split('\n').map((bodyLine) => (bodyLine === line ? bodyLine.replace('- [x] ', '- [ ] ') : bodyLine)).join('\n');
  const labels = labelsOf(world, audit.number).map((name) => ({ name }));
  await putAuditOnForge(world, { number: audit.number, title: audit.title, body, labels, createdAt: audit.filedAt, updatedAt: new Date().toISOString(), ...closeFields(closedAs) });
}

function cannedAudit(world: RegressionWorld, scenarioName: string, recommendation: AuditRecommendation): ScenarioAudit {
  return { ...regressionKeyOf(world, scenarioName), boundary: null, coveringUnitTest: null, recommendation, reason: 'Judged by the audit agent.' };
}

/** The audit the command files for the two scenarios, with the owner's ticks, filed `daysAgo` days ago and still open. */
export async function seedOpenAudit(world: RegressionWorld, daysAgo: number, ticked: string, unticked: string): Promise<void> {
  const filedAt = new Date(Date.now() - daysAgo * DAY_MS);
  const audits = [cannedAudit(world, ticked, AuditRecommendation.Keep), cannedAudit(world, unticked, AuditRecommendation.Remove)];
  const { title, pages, labels } = buildRegressionAudit(audits, filedAt);
  assert.strictEqual(pages.length, 1, 'Expected the seeded audit to fit in one description');
  const at = filedAt.toISOString();
  await putAuditOnForge(world, { number: SEEDED_AUDIT_NUMBER, title, body: pages[0], labels: labels.map((name) => ({ name })), createdAt: at, updatedAt: at, ...closeFields(null) });
}

function requireDecidedAudit(world: RegressionWorld): DecidedAudit {
  const audit = decidedAudits.get(world);
  assert.ok(audit, 'Expected the scenario to have put the audit issue on the forge first');
  return audit;
}

export async function closeAuditOnForge(world: RegressionWorld, closedAs: OwnerClose): Promise<void> {
  assert.ok(world.mockContext, 'mockContext must be initialised in a Before hook');
  const { number } = requireDecidedAudit(world);
  const { issues } = getMockServerState();
  const closed = { ...(issues[String(number)] as Record<string, unknown>), ...closeFields(closedAs), updatedAt: new Date().toISOString() };
  await world.mockContext.setState({ issues: { ...issues, [String(number)]: closed } });
}

export function decidedAuditNumber(world: RegressionWorld): number {
  return requireDecidedAudit(world).number;
}

/** Fails unless the cron's latest run ran the Regression Suite audit decision pass. */
export function assertPassRan(world: RegressionWorld): string {
  const outputs = cronOutputsOf(world);
  const latest = outputs[outputs.length - 1] ?? '';
  assert.ok(latest.includes(PASS_LOG), `Expected the cron's Regression Suite audit decision pass to have run. Last output:\n${outputTail(latest)}`);
  return latest;
}

/** The shadow numbers an issue as it files it; the mock it is replayed against does not, so the number is read from the pass's line. */
export function theFiledRemovalIssue(world: RegressionWorld): FiledRemovalIssue {
  const audit = decidedAuditNumber(world);
  const byCron = filedIssues(world).filter((issue) => !AUDIT_TITLE.test(issue.title));
  const logged = [...webhookOutputsOf(world), ...cronOutputsOf(world)].flatMap((output) => [...output.matchAll(FILED_REMOVAL)]);
  const titles = byCron.map((issue) => issue.title).join(', ') || 'none';
  assert.strictEqual(byCron.length, 1, `Expected the cron to have filed exactly one issue, but it filed ${byCron.length}: ${titles}`);
  assert.match(byCron[0].title, REMOVAL_TITLE, `Expected the cron's one issue to be the removal chore, but it is: ${byCron[0].title}`);
  assert.strictEqual(logged.length, 1, `Expected the cron to have logged filing exactly one audit removal issue, but it logged ${logged.length}`);
  assert.strictEqual(Number(logged[0][2]), audit, `Expected the removal issue to be filed for Regression Suite audit #${audit}, but the cron logged: ${logged[0][0]}`);
  return { ...byCron[0], number: Number(logged[0][1]) };
}

/** Each feature file of `## Scenarios to remove` with the scenario names listed under it. */
export function scenariosToRemove(body: string): Map<string, string[]> {
  const lines = body.split('\n');
  const start = lines.indexOf('## Scenarios to remove');
  const end = lines.findIndex((line, index) => index > start && line.startsWith('## '));
  const listed = new Map<string, string[]>();
  let file: string | null = null;
  for (const line of lines.slice(start + 1, end === -1 ? undefined : end)) {
    const heading = /^### `(.+)`$/.exec(line);
    const scenario = /^- `(.+)`$/.exec(line);
    if (heading) file = heading[1];
    if (scenario && file !== null) listed.set(file, [...(listed.get(file) ?? []), scenario[1]]);
  }
  return listed;
}

export function whatToDo(body: string): string {
  const lines = body.split('\n');
  const start = lines.indexOf('## What to do');
  assert.ok(start !== -1, `Expected the chore issue to hold a "## What to do" section, but its body is:\n${body}`);
  const end = lines.findIndex((line, index) => index > start && line.startsWith('## '));
  return lines.slice(start + 1, end === -1 ? undefined : end).join('\n');
}

function closesIssue(request: RecordedRequest, issueNumber: number): boolean {
  return request.method === 'PATCH' && request.url === `${REPO_PATH}/issues/${issueNumber}` && (JSON.parse(request.body) as { state?: string }).state === 'closed';
}

export function auditWasClosedByCron(world: RegressionWorld): boolean {
  const audit = decidedAuditNumber(world);
  return world.getRecordedRequests().some((request) => closesIssue(request, audit));
}

/** The default branch, and `origin`'s copy of it, still point at the commit they held when the audit was put on the forge. */
export function assertDefaultBranchUnchanged(world: RegressionWorld): void {
  const { defaultBranchHead: before } = requireDecidedAudit(world);
  const workspace = ensureTargetWorkspace(world);
  assert.strictEqual(defaultBranchHead(world), before, `Expected the cron to leave ${DEFAULT_BRANCH} at ${before}`);
  assert.strictEqual(realGit(workspace, 'rev-parse', `origin/${DEFAULT_BRANCH}`), before, `Expected the cron to leave origin/${DEFAULT_BRANCH} at ${before}`);
  const opened = world.getRecordedRequests().filter((request) => request.method === 'POST' && request.url === `${REPO_PATH}/pulls`);
  assert.deepStrictEqual(opened.map((request) => request.body), [], 'Expected the cron to open no pull request');
}
