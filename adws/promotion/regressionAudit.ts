/**
 * Pure. The Regression Suite audit in the proposal format. Its scenarios are keyed by feature file and scenario name, because
 * most regression scenarios belong to no issue. The audit issue holds one checkbox per scenario, a tick meaning "keep", and a
 * suite too large for one issue description continues on numbered page comments whose boxes count like the description's.
 * The description states the page count, and only the earliest comment holding each page's marker is read as that page, so no
 * one else's comment can add or keep a scenario.
 */

import { ADW_NONE_LABEL, ADW_REGRESSION_AUDIT_LABEL } from '../core/adwLabels.ts';
import { normalizeRepoDirectory } from '../core/scenarioDirectories.ts';
import { codeSpan } from '../core/unusedStepIssueBody.ts';
import type { FeatureFileSource } from '../proof/featureScenarioIndex.ts';
import {
  buildKeyedProposalBody,
  readKeyedCandidates,
  shownScenarioName,
  truncatedText,
  type CandidateKeying,
  type ProposalCandidateReading,
  type ProposalDocument,
  type ProposalEntry,
} from './proposalBody.ts';
import { parse as parseScenarios } from './scenarioParser.ts';

export const REGRESSION_AUDIT_SCENARIO_MARKER = 'adw-audit-scenario';
export const REGRESSION_AUDIT_PAGE_MARKER = 'adw-audit-page';
export const REGRESSION_AUDIT_PAGE_COUNT_MARKER = 'adw-audit-page-count';
/** Below the 65,536 characters the forge allows in an issue description or a comment. */
export const MAX_AUDIT_PAGE_LENGTH = 60_000;
export const MAX_AUDIT_REASON_LENGTH = 800;
export const MAX_COVERING_TEST_LENGTH = 300;

export interface AuditScenarioKey {
  readonly featurePath: string;
  readonly scenarioName: string;
}

export enum AuditRecommendation {
  Keep = 'keep',
  Remove = 'remove',
}

export interface ScenarioAudit extends AuditScenarioKey {
  /** The Real Boundary the scenario's step code drives; null when it runs in-process. */
  readonly boundary: string | null;
  readonly coveringUnitTest: string | null;
  readonly recommendation: AuditRecommendation;
  readonly reason: string;
}

export interface RegressionAuditSpec {
  readonly title: string;
  readonly labels: readonly string[];
  /** The first page is the issue's description; each later page is one comment on it. */
  readonly pages: readonly string[];
}

export interface RegressionAuditInventory {
  readonly scenarios: readonly AuditScenarioKey[];
  /** The feature files the Gherkin parser rejects. */
  readonly unparsed: readonly string[];
}

interface AuditCounts {
  readonly scenarios: number;
  readonly boundary: number;
  readonly inProcess: number;
  readonly keep: number;
  readonly remove: number;
}

interface Page {
  readonly entries: readonly ProposalEntry<AuditScenarioKey>[];
  readonly length: number;
}

type AuditEntry = ProposalEntry<AuditScenarioKey>;

const AUDIT_HEADING = '## Regression Suite audit';
const CHECKLIST_HEADING = '### Scenarios';
const NONE_FOUND = 'None found.';
// Both parts are percent-encoded, so neither holds a space, `:`, `<` or `>`: the colon splits them and the space before `-->` ends them.
const ENCODED = "[A-Za-z0-9\\-_.!~*'()%]*";
const AUDIT_MARKER = new RegExp(`<!--\\s*${REGRESSION_AUDIT_SCENARIO_MARKER}:(${ENCODED}):(${ENCODED})\\s*-->`, 'g');
const PAGE_MARKER = new RegExp(`<!--\\s*${REGRESSION_AUDIT_PAGE_MARKER}:(\\d+)\\s*-->`, 'g');
const PAGE_COUNT_MARKER = new RegExp(`<!--\\s*${REGRESSION_AUDIT_PAGE_COUNT_MARKER}:(\\d+)\\s*-->`);
const FEATURE_EXTENSION = '.feature';

function decoded(encoded: string): string | null {
  try {
    return decodeURIComponent(encoded);
  } catch {
    return null;
  }
}

/** A normalised repo-relative feature file, so an edited marker can never point the removal at a file elsewhere. */
function isRepoFeaturePath(featurePath: string): boolean {
  return featurePath.endsWith(FEATURE_EXTENSION) && normalizeRepoDirectory(featurePath) === featurePath;
}

function auditKeyIn(line: string): AuditScenarioKey | null {
  const markers = [...line.matchAll(AUDIT_MARKER)];
  const marker = markers[markers.length - 1];
  if (!marker) return null;

  const featurePath = decoded(marker[1]);
  const scenarioName = decoded(marker[2]);
  if (featurePath === null || scenarioName === null || !isRepoFeaturePath(featurePath)) return null;
  return { featurePath, scenarioName };
}

export const AUDIT_SCENARIO_KEYING: CandidateKeying<AuditScenarioKey> = {
  markerOf: ({ featurePath, scenarioName }) => `<!-- ${REGRESSION_AUDIT_SCENARIO_MARKER}:${encodeURIComponent(featurePath)}:${encodeURIComponent(scenarioName)} -->`,
  titleOf: ({ featurePath, scenarioName }) => `${shownScenarioName(scenarioName)} · ${codeSpan(featurePath)}`,
  keyIn: auditKeyIn,
  isSame: (a, b) => a.featurePath === b.featurePath && a.scenarioName === b.scenarioName,
};

/** The distinct scenario names of the file in position order; null when the Gherkin parser rejects it. */
function scenarioNamesOf(file: FeatureFileSource): readonly string[] | null {
  try {
    return [...new Set(parseScenarios(file.content).map((scenario) => scenario.name))];
  } catch {
    return null;
  }
}

function byPath(a: FeatureFileSource, b: FeatureFileSource): number {
  if (a.path === b.path) return 0;
  return a.path < b.path ? -1 : 1;
}

/** One key per scenario name of each file, in path then position order; a Scenario Outline counts once, a Background never. */
export function regressionAuditScenarios(features: readonly FeatureFileSource[]): RegressionAuditInventory {
  const parsed = [...features].sort(byPath).map((file) => ({ path: file.path, names: scenarioNamesOf(file) }));
  return {
    scenarios: parsed.flatMap(({ path, names }) => (names ?? []).map((scenarioName) => ({ featurePath: path, scenarioName }))),
    unparsed: parsed.filter(({ names }) => names === null).map(({ path }) => path),
  };
}

function counted(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

function executionLevel({ boundary }: ScenarioAudit): string {
  return boundary === null ? 'In-process' : `Real Boundary ${codeSpan(boundary)}`;
}

function recommendationText({ recommendation, reason }: ScenarioAudit): string {
  const verdict = recommendation === AuditRecommendation.Keep ? 'Keep.' : 'Remove.';
  return `${verdict} ${truncatedText(reason, MAX_AUDIT_REASON_LENGTH)}`;
}

function auditEntry(audit: ScenarioAudit): AuditEntry {
  const coveringTest = audit.coveringUnitTest === null ? NONE_FOUND : truncatedText(audit.coveringUnitTest, MAX_COVERING_TEST_LENGTH);
  return {
    featurePath: audit.featurePath,
    scenarioName: audit.scenarioName,
    ticked: audit.recommendation === AuditRecommendation.Keep,
    sections: [
      { heading: 'Execution level', text: executionLevel(audit) },
      { heading: 'Covering unit test', text: coveringTest },
      { heading: 'Recommendation', text: recommendationText(audit) },
    ],
  };
}

function countsOf(audits: readonly ScenarioAudit[]): AuditCounts {
  const boundary = audits.filter((audit) => audit.boundary !== null).length;
  const keep = audits.filter((audit) => audit.recommendation === AuditRecommendation.Keep).length;
  return { scenarios: audits.length, boundary, inProcess: audits.length - boundary, keep, remove: audits.length - keep };
}

function pagesSentence(scenarios: string, pageCount: number): string {
  if (pageCount === 1) return `This audit lists ${scenarios} on 1 page: this description.`;
  const comments = counted(pageCount - 1, 'comment', 'comments');
  return `This audit lists ${scenarios} on ${pageCount} pages: this description and the ${comments} below it. Tick on every page: the boxes of every page count.`;
}

function firstPageIntro(counts: AuditCounts, pageCount: number): readonly string[] {
  const scenarios = counted(counts.scenarios, 'scenario', 'scenarios');
  return [
    `<!-- ${REGRESSION_AUDIT_PAGE_COUNT_MARKER}:${pageCount} -->`,
    `ADW audited the ${scenarios} of the Regression Suite. For each, the audit agent traced its step definitions into the support code to tell whether it drives a Real Boundary or runs in-process, searched the unit tests for one that asserts the same behaviour, and recommends keeping or removing it. ${counted(counts.boundary, 'drives', 'drive')} a Real Boundary and ${counted(counts.inProcess, 'runs', 'run')} in-process; ADW recommends keeping ${counts.keep} and removing ${counts.remove}.`,
    '**To decide:** tick each scenario you want to keep and untick each one you want removed, then close this issue as completed. ADW then files one chore issue that removes the unticked scenarios, the step definitions they leave unused and the Vocabulary Registry phrases no remaining scenario uses. Closing it as not planned, or leaving it open for any length of time, changes nothing: an audit never expires.',
    pagesSentence(scenarios, pageCount),
  ];
}

function firstPage(counts: AuditCounts, pageCount: number, entries: readonly AuditEntry[]): ProposalDocument<AuditScenarioKey> {
  return { heading: AUDIT_HEADING, intro: firstPageIntro(counts, pageCount), checklistHeading: CHECKLIST_HEADING, entries };
}

function laterPage(page: number, pageCount: number, entries: readonly AuditEntry[]): ProposalDocument<AuditScenarioKey> {
  const intro = [`<!-- ${REGRESSION_AUDIT_PAGE_MARKER}:${page} -->`, 'The boxes on this page count like those of the description: tick each scenario to keep and untick each one to remove.'];
  return { heading: `${AUDIT_HEADING}, page ${page} of ${pageCount}`, intro, checklistHeading: CHECKLIST_HEADING, entries };
}

function rendered(document: ProposalDocument<AuditScenarioKey>): string {
  return buildKeyedProposalBody(document, AUDIT_SCENARIO_KEYING);
}

/** What an entry adds to any page it is on: its checklist line and its block, each after one line break. */
function entryLength(entry: AuditEntry): number {
  const bare: ProposalDocument<AuditScenarioKey> = { heading: '', intro: [], checklistHeading: CHECKLIST_HEADING, entries: [] };
  return rendered({ ...bare, entries: [entry] }).length - rendered(bare).length;
}

/** Greedy in inventory order: an entry that does not fit what is left of the page opens the next one, even when it fits no page. */
function withEntry(pages: readonly Page[], entry: AuditEntry, budgetOf: (pageIndex: number) => number): readonly Page[] {
  const length = entryLength(entry);
  const last = pages[pages.length - 1];
  if (last === undefined || last.length + length > budgetOf(pages.length - 1)) return [...pages, { entries: [entry], length }];
  return [...pages.slice(0, -1), { entries: [...last.entries, entry], length: last.length + length }];
}

/**
 * The page count is only known once the entries are packed, so each page's own text is reserved at the length it has for the
 * most pages the suite could take: the pages, rendered with the real count, can only be shorter.
 */
function pagedSuite(counts: AuditCounts, entries: readonly AuditEntry[]): readonly string[] {
  const most = Math.max(entries.length, 2);
  const firstBudget = MAX_AUDIT_PAGE_LENGTH - rendered(firstPage(counts, most, [])).length;
  const laterBudget = MAX_AUDIT_PAGE_LENGTH - rendered(laterPage(most, most, [])).length;
  const budgetOf = (pageIndex: number): number => (pageIndex === 0 ? firstBudget : laterBudget);
  const pages = entries.reduce<readonly Page[]>((packed, entry) => withEntry(packed, entry, budgetOf), []);
  return pages.map((page, index) => rendered(index === 0 ? firstPage(counts, pages.length, page.entries) : laterPage(index + 1, pages.length, page.entries)));
}

/** The audit issue for `audits`, dated by the UTC day of `date`, each scenario ticked when it is recommended to keep. */
export function buildRegressionAudit(audits: readonly ScenarioAudit[], date: Date): RegressionAuditSpec {
  const counts = countsOf(audits);
  const entries = audits.map(auditEntry);
  const single = rendered(firstPage(counts, 1, entries));
  return {
    title: `Regression Suite audit ${date.toISOString().slice(0, 10)}: ${counted(audits.length, 'scenario', 'scenarios')}`,
    labels: [ADW_NONE_LABEL, ADW_REGRESSION_AUDIT_LABEL],
    pages: single.length <= MAX_AUDIT_PAGE_LENGTH ? [single] : pagedSuite(counts, entries),
  };
}

function pagesHeldBy(comment: string): readonly number[] {
  return [...comment.matchAll(PAGE_MARKER)].map((marker) => Number(marker[1]));
}

/** ADW writes the count as the description's first paragraph, above every entry, so the first count marker is its own; a description holding none has one page. */
function pageCountOf(body: string): number {
  const marker = PAGE_COUNT_MARKER.exec(body);
  return marker === null ? 1 : Number(marker[1]);
}

function isEarliestHolder(comments: readonly string[], page: number, index: number): boolean {
  return comments.findIndex((comment) => pagesHeldBy(comment).includes(page)) === index;
}

/**
 * ADW posts its pages right after filing the audit and the forge lists comments oldest first, so the earliest comment holding a
 * page's marker is ADW's page. A later comment holding it, or one holding only a page outside 2 to the description's count, is
 * someone else's and is not read.
 */
function adwPageComments(body: string, comments: readonly string[]): readonly string[] {
  const pageCount = pageCountOf(body);
  const isAdwPage = (comment: string, index: number): boolean =>
    pagesHeldBy(comment).some((page) => page >= 2 && page <= pageCount && isEarliestHolder(comments, page, index));
  return comments.filter(isAdwPage);
}

/** The scenarios of the description and of ADW's own page comments, each once, ticked when any of its lines is; no other comment is read. */
export function readAuditScenarios(body: string, comments: readonly string[]): readonly ProposalCandidateReading<AuditScenarioKey>[] {
  return readKeyedCandidates([body, ...adwPageComments(body, comments)].join('\n'), AUDIT_SCENARIO_KEYING);
}

/** The pages 2..`pageCount` whose page marker no comment holds. */
export function missingAuditPages(pageCount: number, comments: readonly string[]): readonly number[] {
  const held = new Set(comments.flatMap(pagesHeldBy));
  return Array.from({ length: Math.max(0, pageCount - 1) }, (_, index) => index + 2).filter((page) => !held.has(page));
}
