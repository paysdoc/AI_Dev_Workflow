import { describe, expect, it } from 'vitest';
import type { NominationKey } from '../nominationCollector.ts';
import * as current from '../proposalBody.ts';
import * as legacy from './legacy/proposalBody.legacy.ts';

/**
 * The proposal module, generalised over a candidate keying, must build and read exactly what the base branch's copy does. Both
 * are run on the same seeded random inputs; every failure names the seed and the iteration that reproduce it.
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

function times<T>(count: number, make: () => T): T[] {
  return Array.from({ length: count }, make);
}

function why(iteration: number): string {
  return `seed ${SEED}, iteration ${iteration}`;
}

const ISSUES = [1, 2, 1201, Number.MAX_SAFE_INTEGER];
const NAME_PARTS = ['', 'An order is refunded', 'Ünïcödé 🚀 scenario', 'A `ticked` name', 'ends -->', '<!-- opens', '100%', 'a:b:c', ' spaced  out ', 'line\r\nbreak', 'n'.repeat(400)];
const TEXT_PARTS = [
  'Plain text.',
  '## A heading',
  '- [ ] a checkbox line',
  '> - [x] a quoted checkbox',
  '<!-- adw-candidate:1:x --> hidden',
  'one\r\ntwo\rthree',
  'q'.repeat(current.MAX_ANALYSIS_TEXT_LENGTH + 37),
  '1. [X] numbered',
  '   # indented hash',
  '',
  '  ',
];
const DATES = [new Date(0), new Date('2024-02-29T12:00:00Z'), new Date('9999-12-31T23:59:59Z')];
const PATHS = ['features/per-issue/feature-1201.feature', 'features/a b/`x`.feature', ''];
const MALFORMED = [
  '<!-- adw-candidate:12:%E0%A4%A -->',
  '<!-- adw-candidate:0:name -->',
  '<!-- adw-candidate:-3:name -->',
  '<!-- adw-candidate:99999999999999999999:name -->',
  '<!-- adw-candidate:12: -->',
  '<!-- adw-candidate:12 -->',
  '<!--adw-candidate:12:x-->',
];
const NOISE = ['-', '*', '+', ' ', '[', ']', 'x', 'X', '\n', '\r\n', '>', '1.', '<!--', '-->', 'adw-candidate:', ':', '7', '%20', '#'];

function randomName(r: Random): string {
  return times(r.int(1, 2), () => r.pick(NAME_PARTS)).join(r.pick(['', ' ', '\n']));
}

function randomKey(r: Random): NominationKey {
  return { issueNumber: r.pick(ISSUES), scenarioName: randomName(r) };
}

function randomText(r: Random): string {
  return times(r.int(1, 3), () => r.pick(TEXT_PARTS)).join(r.pick(['\n', ' ', '\r\n']));
}

function randomOverlaps(r: Random): string[] {
  return r.pick([[], ['  '], ['multi\nline overlap'], times(r.int(0, 8), () => r.pick(['o', 'p'.repeat(current.MAX_OVERLAP_TEXT_LENGTH + 5), ' ', randomText(r)]))]);
}

function randomCandidate(r: Random): current.PromotionCandidate {
  return { ...randomKey(r), featurePath: r.pick(PATHS), qualification: randomText(r), fit: randomText(r), overlaps: randomOverlaps(r) };
}

function randomDocument(r: Random): current.ProposalDocument {
  const entry = (): current.ProposalEntry => ({
    ...randomKey(r),
    ticked: r.chance(),
    featurePath: r.pick(PATHS),
    sections: times(r.pick([0, 1, 3]), () => ({ heading: r.pick(['Why', '', 'A **bold** one']), text: randomText(r) })),
  });
  return { heading: r.pick(['', '## Heading']), intro: times(r.pick([0, 1, 2]), () => randomText(r)), checklistHeading: r.pick(['### Candidates', '']), entries: times(r.pick([0, 1, 3, 7]), entry) };
}

function mutatedLine(r: Random, line: string): string[] {
  const mutations: readonly (() => string[])[] = [
    () => [line.replace('[ ]', r.pick(['[x]', '[X]']))],
    () => [line.replace(/\[[xX]\]/, '[ ]')],
    () => [line, line],
    () => [`> ${line}`],
    () => [`  ${line}`],
    () => [`    ${line}`],
    () => [line.replace(/^- /, '1. ')],
    () => [line.replace(/^(- \[[ xX]\] )/, `$1${randomText(r)} `)],
    () => [`${line} ${legacy.candidateMarker(randomKey(r))}`],
    () => [`${line} ${line.slice(line.indexOf('<!--'))}`],
    () => [`${line} ${r.pick(MALFORMED)}`],
  ];
  return r.pick(mutations)();
}

function mutatedBody(r: Random, body: string): string {
  const lines = body.split('\n');
  const edited = times(r.int(1, 6), () => r.int(0, lines.length - 1));
  const result = lines.flatMap((line, index) => (edited.includes(index) ? mutatedLine(r, line) : [line]));
  return result.join(r.chance() ? '\r\n' : '\n');
}

function randomNoise(r: Random): string {
  return times(r.int(0, 60), () => r.pick(NOISE)).join('');
}

function expectSameReading(body: string, iteration: number): void {
  expect(current.readProposalCandidates(body), why(iteration)).toEqual(legacy.readProposalCandidates(body));
  expect(current.tickedCandidates(body), why(iteration)).toEqual(legacy.tickedCandidates(body));
}

describe('proposalBody, generalised over a candidate keying, behaves as the base branch copy', () => {
  it('candidateMarker and isSameCandidate', () => {
    const r = seeded(SEED);
    for (let iteration = 0; iteration < ITERATIONS; iteration++) {
      const a = randomKey(r);
      const b = r.chance() ? { ...a } : randomKey(r);
      expect(current.candidateMarker(a), why(iteration)).toBe(legacy.candidateMarker(a));
      expect(current.isSameCandidate(a, b), why(iteration)).toBe(legacy.isSameCandidate(a, b));
    }
  });

  it('buildPromotionProposal', () => {
    const r = seeded(SEED);
    for (let iteration = 0; iteration < ITERATIONS; iteration++) {
      const candidates = times(r.pick([0, 1, 12]), () => randomCandidate(r));
      const date = r.pick(DATES);
      expect(current.buildPromotionProposal(candidates, date), why(iteration)).toEqual(legacy.buildPromotionProposal(candidates, date));
    }
  });

  it('buildProposalBody', () => {
    const r = seeded(SEED);
    for (let iteration = 0; iteration < ITERATIONS; iteration++) {
      const document = randomDocument(r);
      expect(current.buildProposalBody(document), why(iteration)).toBe(legacy.buildProposalBody(document));
    }
  });

  it('readProposalCandidates and tickedCandidates on built and mutated bodies', () => {
    const r = seeded(SEED);
    for (let iteration = 0; iteration < ITERATIONS; iteration++) {
      const body = legacy.buildProposalBody(randomDocument(r));
      expectSameReading(body, iteration);
      expectSameReading(mutatedBody(r, body), iteration);
    }
  });

  it("readProposalCandidates and tickedCandidates on malformed markers, '' and noise", () => {
    const r = seeded(SEED);
    expectSameReading('', -1);
    for (let iteration = 0; iteration < ITERATIONS; iteration++) {
      const line = `${r.pick(['- [ ] ', '- [x] ', '* [X] ', '  + [ ] '])}${randomName(r)} ${r.pick(MALFORMED)}`;
      expectSameReading(line, iteration);
      expectSameReading(randomNoise(r), iteration);
    }
  });
});
