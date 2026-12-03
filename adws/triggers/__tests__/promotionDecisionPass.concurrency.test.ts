/**
 * The webhook's run of the pass and the cron's run of it share the repository's forge and its one decline checkout. Each test
 * here runs the pass against one forge in memory that every run reads and writes, standing for that shared forge.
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
import type { FeatureFileSource } from '../../proof/featureScenarioIndex';
import type { NominationKey } from '../../promotion/nominationCollector';
import type { DecisionProposalRef, ProposalCloseReason } from '../../promotion/promotionDecider';
import type { ImplementationIssueRef } from '../../promotion/promotionImplementationIssue';
import type { ProposalIssueSpec } from '../../promotion/proposalBody';
import type { SweepBase } from '../perIssueSweepPersist';
import { DecisionPassKind, acquireDecisionPassLock, releaseDecisionPassLock } from '../decisionPassLock';
import type { DeclineLanding, NominationDeclineEdit } from '../promotionDecisionDefaults';
import { runPromotionDecisionPass, type PromotionDecisionPassDeps } from '../promotionDecisionPass';
import { BASE, FIRST_FILED, INVOICE, PROPOSAL, REFUND, daysAgo, perIssueFile, proposal } from './promotionDecisionPass.helpers';

const NOW = new Date('2026-11-28T12:00:00Z');
const REPO: RepoIdentifier = { owner: 'acme', repo: 'widgets', platform: Platform.GitHub };
const FAST_WAIT = { attempts: 100, retryMs: 1 };
const FEATURES: readonly FeatureFileSource[] = [REFUND, INVOICE].map((key) => perIssueFile(key));
const IN_FLIGHT_LINE = 'promotionDecisionPass: another Promotion Proposal decision pass of this repository is still running — acting on none this time';

type PassOverrides = Partial<Omit<PromotionDecisionPassDeps, 'boundary'>>;

interface ProposalAsOwnerLeftIt {
  readonly state: string;
  readonly closeReason: ProposalCloseReason;
  readonly ticked: readonly NominationKey[];
  readonly createdAt: Date;
}

/** Closed as completed with `An order is refunded` ticked and `An invoice is sent` not. */
const APPROVED: ProposalAsOwnerLeftIt = { state: 'CLOSED', closeReason: 'completed', ticked: [REFUND], createdAt: daysAgo(5) };
const EXPIRED: ProposalAsOwnerLeftIt = { state: 'OPEN', closeReason: 'unread', ticked: [], createdAt: daysAgo(31) };

/** Stands for the forge's latency, during which a run in another process goes on. */
function yieldToTheOtherRun(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** One forge and one decline checkout in memory that every run reads and writes; what they do is kept in the order it happened. */
function sharedForge({ asLeft = APPROVED, latency = false }: { asLeft?: ProposalAsOwnerLeftIt; latency?: boolean } = {}) {
  const comments: string[] = [];
  const implementationIssues: ImplementationIssueRef[] = [];
  const events: string[] = [];
  const log = vi.fn();
  const forge = { state: asLeft.state, closeReason: asLeft.closeReason, checkoutsInUse: 0, mostCheckoutsInUse: 0 };
  const listed = (): DecisionProposalRef =>
    proposal({ state: forge.state, closeReason: forge.closeReason, offered: [REFUND, INVOICE], ticked: asLeft.ticked, createdAt: asLeft.createdAt, comments: [...comments] });

  const run = (overrides: PassOverrides = {}): PromotionDecisionPassDeps => ({
    boundary: {} as LaunchBoundary,
    now: NOW,
    log,
    lockPass: async () => {
      events.push('lock');
      return true;
    },
    unlockPass: () => {
      events.push('unlock');
    },
    listProposals: () => {
      events.push('list');
      return [listed()];
    },
    listImplementationIssues: () => [...implementationIssues],
    prepareBase: (): SweepBase | null => {
      forge.checkoutsInUse += 1;
      forge.mostCheckoutsInUse = Math.max(forge.mostCheckoutsInUse, forge.checkoutsInUse);
      events.push('prepare');
      return BASE;
    },
    readPerIssueFeatures: () => FEATURES,
    persistDeclines: async (_proposalNumber: number, edits: readonly NominationDeclineEdit[]): Promise<DeclineLanding> => {
      if (edits.length === 0) return 'nothing_to_change';
      if (latency) await yieldToTheOtherRun();
      events.push('decline');
      return 'landed';
    },
    fileImplementationIssue: async (spec: ProposalIssueSpec) => {
      if (latency) await yieldToTheOtherRun();
      const number = FIRST_FILED + implementationIssues.length;
      implementationIssues.push({ number, body: spec.body, state: 'OPEN' });
      events.push('file');
      return number;
    },
    recordDecision: (_proposalNumber: number, comment: string) => {
      comments.push(comment);
      events.push('record');
      return true;
    },
    closeProposal: async () => {
      forge.state = 'CLOSED';
      forge.closeReason = 'completed';
      events.push('close');
      return true;
    },
    cleanupBase: () => {
      forge.checkoutsInUse -= 1;
      events.push('cleanup');
    },
    ...overrides,
  });
  return { run, forge, implementationIssues, events, log };
}

let stateDir = '';

/** The real lock, in a state directory of the test's own, with a wait short enough for a test. */
function realLock(): PassOverrides {
  return {
    lockPass: () => acquireDecisionPassLock(REPO, DecisionPassKind.Promotion, { stateDir, wait: FAST_WAIT }),
    unlockPass: () => releaseDecisionPassLock(REPO, DecisionPassKind.Promotion, { stateDir }),
  };
}

function count(events: readonly string[], event: string): number {
  return events.filter((recorded) => recorded === event).length;
}

beforeEach(() => {
  stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'promotion-pass-concurrency-test-'));
});

afterEach(() => {
  fs.rmSync(stateDir, { recursive: true, force: true });
});

describe('runPromotionDecisionPass — runs on one shared forge', () => {
  it('two passes run back to back on the same approved proposal file exactly one implementation issue and land one decline', async () => {
    const shared = sharedForge();

    const first = await runPromotionDecisionPass(shared.run());
    const second = await runPromotionDecisionPass(shared.run());

    expect(first).toEqual({ kind: 'acted', outcomes: [{ kind: 'approved', proposal: PROPOSAL, implementationIssue: FIRST_FILED, approved: [REFUND], declined: [INVOICE], missing: [] }] });
    expect(second).toEqual({ kind: 'skipped', reason: 'nothing_to_decide' });
    expect(shared.implementationIssues).toHaveLength(1);
    expect(count(shared.events, 'decline')).toBe(1);
  });

  it('without the pass lock, two simultaneous runs both miss the marker lookup and file two implementation issues', async () => {
    const shared = sharedForge({ latency: true });

    const outcomes = await Promise.all([runPromotionDecisionPass(shared.run()), runPromotionDecisionPass(shared.run())]);

    expect(outcomes.map((outcome) => outcome.kind)).toEqual(['acted', 'acted']);
    expect(shared.implementationIssues.map((issue) => issue.number)).toEqual([FIRST_FILED, FIRST_FILED + 1]);
  });

  it('with the pass lock, two simultaneous runs file exactly one implementation issue and never use the decline checkout at the same time', async () => {
    const shared = sharedForge({ latency: true });

    const outcomes = await Promise.all([runPromotionDecisionPass(shared.run(realLock())), runPromotionDecisionPass(shared.run(realLock()))]);

    expect(outcomes).toContainEqual({ kind: 'acted', outcomes: [expect.objectContaining({ kind: 'approved', proposal: PROPOSAL, implementationIssue: FIRST_FILED })] });
    expect(outcomes).toContainEqual({ kind: 'skipped', reason: 'nothing_to_decide' });
    expect(shared.implementationIssues).toHaveLength(1);
    expect(shared.forge.mostCheckoutsInUse).toBe(1);
    expect(fs.readdirSync(path.join(stateDir, 'decision_pass_locks'))).toEqual([]);
  });

  it("the pass the webhook runs on ADW's own close of an expired proposal acts on nothing and closes nothing again", async () => {
    const shared = sharedForge({ asLeft: EXPIRED });
    const closeProposal = vi.fn(shared.run().closeProposal);

    const expiry = await runPromotionDecisionPass(shared.run({ closeProposal }));
    const onTheClose = await runPromotionDecisionPass(shared.run({ closeProposal }));

    expect(expiry).toMatchObject({ kind: 'acted', outcomes: [{ kind: 'declined', proposal: PROPOSAL, reason: 'expired' }] });
    expect(onTheClose).toEqual({ kind: 'skipped', reason: 'nothing_to_decide' });
    expect(closeProposal).toHaveBeenCalledOnce();
  });

  it('acts on nothing, and prepares no checkout, when another run holds the lock for the whole wait', async () => {
    const shared = sharedForge();
    const listProposals = vi.fn(() => [proposal({ state: 'CLOSED', closeReason: 'completed', offered: [REFUND, INVOICE], ticked: [REFUND] })]);
    const prepareBase = vi.fn((): SweepBase | null => BASE);
    const unlockPass = vi.fn();

    const outcome = await runPromotionDecisionPass(shared.run({ lockPass: async () => false, listProposals, prepareBase, unlockPass }));

    expect(outcome).toEqual({ kind: 'skipped', reason: 'pass_in_flight' });
    expect(listProposals).not.toHaveBeenCalled();
    expect(prepareBase).not.toHaveBeenCalled();
    expect(unlockPass).not.toHaveBeenCalled();
    expect(shared.log).toHaveBeenCalledWith(IN_FLIGHT_LINE, 'warn');
  });

  it('releases the lock only after the decline checkout is cleaned up', async () => {
    const shared = sharedForge();

    await runPromotionDecisionPass(shared.run());

    expect(shared.events).toEqual(['lock', 'list', 'prepare', 'file', 'decline', 'record', 'cleanup', 'unlock']);
  });
});
