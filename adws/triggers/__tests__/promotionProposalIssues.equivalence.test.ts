import { describe, expect, it } from 'vitest';
import type { IssueListEntry, IssueListQuery } from '@paysdoc/devplatform';
import * as current from '../promotionProposalIssues';
import * as legacy from './legacy/promotionProposalIssues.legacy';

/**
 * The forge listings, parameterised by label, must ask the forge exactly what the base branch's copy asks, in the same order, and
 * return exactly what it returns. Both are run against the same seeded random listings; every failure names the seed and the
 * iteration that reproduce it.
 */
const SEED = 1147;
const ITERATIONS = 500;

interface Random {
  readonly int: (min: number, max: number) => number;
  readonly pick: <T>(items: readonly T[]) => T;
  readonly chance: () => boolean;
}

function seeded(seed: number): Random {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number): number => min + Math.floor(next() * (max - min + 1));
  return { int, pick: (items) => items[int(0, items.length - 1)], chance: () => next() < 0.5 };
}

function why(iteration: number): string {
  return `seed ${SEED}, iteration ${iteration}`;
}

const LABELS = ['adw:none', 'promotion-proposal', 'regression-promotion', 'adw:chore', 'bug'];
const SEARCHES = [current.PROMOTION_PROPOSAL_SEARCH, current.PROPOSAL_NOT_PLANNED_SEARCH, current.PROPOSAL_COMPLETED_SEARCH, current.PROMOTION_IMPLEMENTATION_SEARCH, 'label:"other"'];

type Listings = Readonly<Record<string, readonly IssueListEntry[]>>;

function randomEntry(r: Random, number: number): IssueListEntry {
  const labels = r.pick([undefined, [], LABELS.filter(() => r.chance()).map((name) => ({ name }))]);
  const comments = r.pick([undefined, [], [{ body: `comment on ${number}` }, { body: '<!-- adw-proposal-decision:declined -->' }]]);
  return {
    number,
    body: r.pick([`body of ${number}`, null as unknown as string, '', undefined as unknown as string]),
    state: r.pick(['OPEN', 'CLOSED', 'open', undefined as unknown as string]),
    labels,
    createdAt: r.pick(['2026-11-01T00:00:00Z', undefined as unknown as string, 'not a date']),
    comments,
  } as IssueListEntry;
}

/** One listing per search, drawn from one pool of numbers, so the not-planned and completed listings overlap. */
function randomListings(r: Random): Listings {
  const pool = Array.from({ length: r.int(0, 12) }, (_, index) => 100 + index);
  const listing = (): IssueListEntry[] => pool.filter(() => r.chance()).map((number) => randomEntry(r, number));
  return Object.fromEntries(SEARCHES.map((search) => [search, listing()]));
}

interface RecordingLister {
  readonly calls: IssueListQuery[];
  readonly listIssues: (query: IssueListQuery) => readonly IssueListEntry[];
}

/** Answers each search with its listing; throws on call `failAt` when one is given. */
function recordingLister(listings: Listings, failAt: number | null = null): RecordingLister {
  const calls: IssueListQuery[] = [];
  return {
    calls,
    listIssues: (query) => {
      calls.push(structuredClone(query));
      if (failAt !== null && calls.length === failAt) throw new Error(`forge down at call ${failAt}`);
      return listings[query.search ?? ''] ?? [];
    },
  };
}

type Lister = Parameters<typeof current.listDecisionProposals>[0];

function outcomeOf<T>(run: (tracker: Lister) => T, tracker: RecordingLister): { readonly value?: T; readonly error?: string } {
  try {
    return { value: run(tracker) };
  } catch (error) {
    return { error: String(error) };
  }
}

function expectSameListing<T>(iteration: number, listings: Listings, runCurrent: (tracker: Lister) => T, runLegacy: (tracker: Lister) => T, failAt: number | null = null): void {
  const currentTracker = recordingLister(listings, failAt);
  const legacyTracker = recordingLister(listings, failAt);
  expect(outcomeOf(runCurrent, currentTracker), why(iteration)).toEqual(outcomeOf(runLegacy, legacyTracker));
  expect(currentTracker.calls, why(iteration)).toEqual(legacyTracker.calls);
}

describe('the forge listings, parameterised by label, behave as the base branch copy', () => {
  it('listDecisionProposals', () => {
    const constants = (module: typeof current | typeof legacy) => [module.PROMOTION_PROPOSAL_SEARCH, module.PROPOSAL_NOT_PLANNED_SEARCH, module.PROPOSAL_COMPLETED_SEARCH, module.PROMOTION_IMPLEMENTATION_SEARCH, module.PROPOSAL_LIST_LIMIT];
    expect(constants(current)).toEqual(constants(legacy));
    const r = seeded(SEED);
    for (let iteration = 0; iteration < ITERATIONS; iteration++) {
      const failAt = r.pick([null, null, 1, 2, 3]);
      expectSameListing(iteration, randomListings(r), current.listDecisionProposals, legacy.listDecisionProposals, failAt);
    }
  });

  it('listPromotionProposals, open and all', () => {
    const r = seeded(SEED);
    for (let iteration = 0; iteration < ITERATIONS; iteration++) {
      const state = r.pick(['open', 'all'] as const);
      const failAt = r.pick([null, null, 1]);
      expectSameListing(iteration, randomListings(r), (tracker) => current.listPromotionProposals(tracker, state), (tracker) => legacy.listPromotionProposals(tracker, state), failAt);
    }
  });

  it('listImplementationIssues, open and all', () => {
    const r = seeded(SEED);
    for (let iteration = 0; iteration < ITERATIONS; iteration++) {
      const state = r.pick(['open', 'all'] as const);
      const failAt = r.pick([null, null, 1]);
      expectSameListing(iteration, randomListings(r), (tracker) => current.listImplementationIssues(tracker, state), (tracker) => legacy.listImplementationIssues(tracker, state), failAt);
    }
  });

  it('closeReasonOf', () => {
    const r = seeded(SEED);
    for (let iteration = 0; iteration < ITERATIONS; iteration++) {
      const numbers = Array.from({ length: 6 }, (_, index) => index);
      const notPlanned = new Set(numbers.filter(() => r.chance()));
      const completed = new Set(numbers.filter(() => r.chance()));
      const number = r.pick(numbers);
      expect(current.closeReasonOf(number, notPlanned, completed), why(iteration)).toBe(legacy.closeReasonOf(number, notPlanned, completed));
    }
  });
});
