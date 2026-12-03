/**
 * The webhook's run of the pass and the cron's run of it share the repository's forge. Each test here runs the pass against one
 * forge in memory that every run reads and writes, standing for that shared forge.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Platform, type RepoIdentifier } from '@paysdoc/devplatform';

vi.mock('../../core/processLiveness', () => ({
  getProcessStartTime: vi.fn(() => 'fake-start-time'),
  isProcessLive: vi.fn(() => true),
}));

vi.mock('../../core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../core')>()),
  log: vi.fn(),
}));

import type { LaunchBoundary } from '../../core';
import type { DecisionProposalRef } from '../../promotion/promotionDecider';
import type { ImplementationIssueRef } from '../../promotion/promotionImplementationIssue';
import type { ProposalIssueSpec } from '../../promotion/proposalBody';
import { AUDIT_SCENARIO_KEYING, AuditRecommendation, buildRegressionAudit, type AuditScenarioKey } from '../../promotion/regressionAudit';
import { DecisionPassKind, acquireDecisionPassLock, releaseDecisionPassLock } from '../decisionPassLock';
import { runRegressionAuditDecisionPass, type RegressionAuditDecisionPassDeps } from '../regressionAuditDecisionPass';

const NOW = new Date('2026-11-28T12:00:00Z');
const AUDIT = 1500;
const FIRST_FILED = 1600;
const REPO: RepoIdentifier = { owner: 'acme', repo: 'widgets', platform: Platform.GitHub };
const FAST_WAIT = { attempts: 100, retryMs: 1 };
const PLACED: AuditScenarioKey = { featurePath: 'features/regression/orders.feature', scenarioName: 'An order is placed' };
const CANCELLED: AuditScenarioKey = { featurePath: 'features/regression/orders.feature', scenarioName: 'An order is cancelled' };
const COMPUTED: AuditScenarioKey = { featurePath: 'features/regression/invoices.feature', scenarioName: 'An invoice total is computed' };
const SUITE = [PLACED, CANCELLED, COMPUTED];
const IN_FLIGHT_LINE = 'regressionAuditDecisionPass: another Regression Suite audit decision pass of this repository is still running — acting on none this time';

type PassOverrides = Partial<Omit<RegressionAuditDecisionPassDeps, 'boundary'>>;

/** Closed as completed with `An order is placed` ticked, as the owner leaves it. */
function closedAudit(comments: readonly string[]): DecisionProposalRef {
  const audits = SUITE.map((key) => ({ ...key, boundary: null, coveringUnitTest: null, reason: 'r', recommendation: AUDIT_SCENARIO_KEYING.isSame(key, PLACED) ? AuditRecommendation.Keep : AuditRecommendation.Remove }));
  return { number: AUDIT, state: 'CLOSED', closeReason: 'completed', body: buildRegressionAudit(audits, NOW).pages[0], createdAt: NOW.toISOString(), comments };
}

/** Stands for the forge's latency, during which a run in another process goes on. */
function yieldToTheOtherRun(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** One forge in memory that every run reads and writes; what they do is kept in the order it happened. */
function sharedForge({ latency = false }: { latency?: boolean } = {}) {
  const comments: string[] = [];
  const removalIssues: ImplementationIssueRef[] = [];
  const events: string[] = [];
  const log = vi.fn();
  const run = (overrides: PassOverrides = {}): RegressionAuditDecisionPassDeps => ({
    boundary: {} as LaunchBoundary,
    log,
    lockPass: async () => {
      events.push('lock');
      return true;
    },
    unlockPass: () => {
      events.push('unlock');
    },
    listAudits: () => {
      events.push('list');
      return [closedAudit([...comments])];
    },
    listRemovalIssues: () => [...removalIssues],
    fileRemovalIssue: async (spec: ProposalIssueSpec) => {
      if (latency) await yieldToTheOtherRun();
      const number = FIRST_FILED + removalIssues.length;
      removalIssues.push({ number, body: spec.body, state: 'OPEN' });
      events.push('file');
      return number;
    },
    recordDecision: (_auditNumber: number, comment: string) => {
      comments.push(comment);
      events.push('record');
      return true;
    },
    ...overrides,
  });
  return { run, comments, removalIssues, events, log };
}

let stateDir = '';

/** The real lock, in a state directory of the test's own, with a wait short enough for a test. */
function realLock(): PassOverrides {
  return {
    lockPass: () => acquireDecisionPassLock(REPO, DecisionPassKind.RegressionAudit, { stateDir, wait: FAST_WAIT }),
    unlockPass: () => releaseDecisionPassLock(REPO, DecisionPassKind.RegressionAudit, { stateDir }),
  };
}

beforeEach(() => {
  stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-pass-concurrency-test-'));
});

afterEach(() => {
  fs.rmSync(stateDir, { recursive: true, force: true });
});

describe('runRegressionAuditDecisionPass — runs on one shared forge', () => {
  it('two passes run back to back on the same closed audit file exactly one removal issue', async () => {
    const forge = sharedForge();

    const first = await runRegressionAuditDecisionPass(forge.run());
    const second = await runRegressionAuditDecisionPass(forge.run());

    expect(first).toMatchObject({ kind: 'acted', outcomes: [{ kind: 'removal_filed', audit: AUDIT, removalIssue: FIRST_FILED }] });
    expect(second).toEqual({ kind: 'skipped', reason: 'nothing_to_decide' });
    expect(forge.removalIssues).toHaveLength(1);
  });

  it('without the pass lock, two simultaneous runs both miss the marker lookup and file two removal issues', async () => {
    const forge = sharedForge({ latency: true });

    const outcomes = await Promise.all([runRegressionAuditDecisionPass(forge.run()), runRegressionAuditDecisionPass(forge.run())]);

    expect(outcomes.map((outcome) => outcome.kind)).toEqual(['acted', 'acted']);
    expect(forge.removalIssues.map((issue) => issue.number)).toEqual([FIRST_FILED, FIRST_FILED + 1]);
  });

  it('with the pass lock, two simultaneous runs file exactly one removal issue and the run that waited finds the decision recorded', async () => {
    const forge = sharedForge({ latency: true });

    const outcomes = await Promise.all([runRegressionAuditDecisionPass(forge.run(realLock())), runRegressionAuditDecisionPass(forge.run(realLock()))]);

    expect(outcomes).toContainEqual({ kind: 'acted', outcomes: [expect.objectContaining({ kind: 'removal_filed', audit: AUDIT, removalIssue: FIRST_FILED })] });
    expect(outcomes).toContainEqual({ kind: 'skipped', reason: 'nothing_to_decide' });
    expect(forge.removalIssues).toHaveLength(1);
    expect(fs.readdirSync(path.join(stateDir, 'decision_pass_locks'))).toEqual([]);
  });

  it('takes the lock before it lists the audits and releases it after it recorded the decision', async () => {
    const forge = sharedForge();

    await runRegressionAuditDecisionPass(forge.run());

    expect(forge.events).toEqual(['lock', 'list', 'file', 'record', 'unlock']);
  });

  it('releases the lock also when it acts on nothing or cannot list the audits', async () => {
    const forge = sharedForge();
    const listings: PassOverrides['listAudits'][] = [() => [], () => { throw new Error('forge down'); }];

    for (const listAudits of listings) {
      const unlockPass = vi.fn();
      const outcome = await runRegressionAuditDecisionPass(forge.run({ listAudits, unlockPass }));
      expect(outcome.kind).toBe('skipped');
      expect(unlockPass).toHaveBeenCalledOnce();
    }
  });

  it('acts on nothing, and releases nothing, when another run holds the lock for the whole wait', async () => {
    const forge = sharedForge();
    const listAudits = vi.fn(() => [closedAudit([])]);
    const unlockPass = vi.fn();

    const outcome = await runRegressionAuditDecisionPass(forge.run({ lockPass: async () => false, listAudits, unlockPass }));

    expect(outcome).toEqual({ kind: 'skipped', reason: 'pass_in_flight' });
    expect(listAudits).not.toHaveBeenCalled();
    expect(unlockPass).not.toHaveBeenCalled();
    expect(forge.removalIssues).toEqual([]);
    expect(forge.log).toHaveBeenCalledWith(IN_FLIGHT_LINE, 'warn');
  });

  it('counts a lockPass that throws as a lock not taken and still never throws', async () => {
    const forge = sharedForge();
    const listAudits = vi.fn(() => [closedAudit([])]);
    const unlockPass = vi.fn();
    const lockPass = vi.fn(async (): Promise<boolean> => {
      throw new Error('disk full');
    });

    const outcome = await runRegressionAuditDecisionPass(forge.run({ lockPass, listAudits, unlockPass }));

    expect(outcome).toEqual({ kind: 'skipped', reason: 'pass_in_flight' });
    expect(listAudits).not.toHaveBeenCalled();
    expect(unlockPass).not.toHaveBeenCalled();
    expect(forge.log).toHaveBeenCalledWith(expect.stringContaining('disk full'), 'error');
  });
});
