import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../commandAgent', () => ({
  runCommandAgent: vi.fn(),
}));

import { runCommandAgent } from '../commandAgent';
import { extractRegressionAudits, regressionAuditSchema, runRegressionAuditAgent } from '../regressionAuditAgent';
import { AuditRecommendation, type AuditScenarioKey, type ScenarioAudit } from '../../promotion/regressionAudit';

const PLACED: AuditScenarioKey = { featurePath: 'features/regression/orders.feature', scenarioName: 'An order is placed' };
const COMPUTED: AuditScenarioKey = { featurePath: 'features/regression/invoices.feature', scenarioName: 'An invoice total is computed' };
const SCENARIOS = [PLACED, COMPUTED];

function entry(key: AuditScenarioKey, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    featurePath: key.featurePath,
    scenarioName: key.scenarioName,
    boundary: 'cli',
    coveringUnitTest: null,
    recommendation: 'keep',
    reason: 'It drives the cli and no unit test asserts the same.',
    ...overrides,
  };
}

function auditOf(key: AuditScenarioKey, overrides: Partial<ScenarioAudit> = {}): ScenarioAudit {
  return { ...key, boundary: 'cli', coveringUnitTest: null, recommendation: AuditRecommendation.Keep, reason: 'It drives the cli and no unit test asserts the same.', ...overrides };
}

const extract = extractRegressionAudits(SCENARIOS);

function errorOf(output: string): string {
  const result = extract(output);
  expect(result.success).toBe(false);
  return result.success ? '' : result.error;
}

function answer(...entries: Record<string, unknown>[]): string {
  return JSON.stringify(entries);
}

describe('extractRegressionAudits', () => {
  it('accepts a bare or fenced array and returns the audits in scenario order', () => {
    const reversed = answer(entry(COMPUTED), entry(PLACED));
    const expected = { success: true, data: [auditOf(PLACED), auditOf(COMPUTED)] };
    expect(extract(reversed)).toEqual(expected);
    expect(extract(`Here is the audit:\n\`\`\`json\n${reversed}\n\`\`\`\nDone.`)).toEqual(expected);
  });

  it('trims text and reads a blank coveringUnitTest as null', () => {
    const padded = answer(entry(PLACED, { coveringUnitTest: '  ', reason: '  Kept.  ' }), entry(COMPUTED, { boundary: null, coveringUnitTest: ' test/a.test.ts — adds ', recommendation: 'remove' }));
    expect(extract(padded)).toEqual({
      success: true,
      data: [auditOf(PLACED, { reason: 'Kept.' }), auditOf(COMPUTED, { boundary: null, coveringUnitTest: 'test/a.test.ts — adds', recommendation: AuditRecommendation.Remove })],
    });
    const leftOut = answer({ featurePath: PLACED.featurePath, scenarioName: PLACED.scenarioName, recommendation: 'keep', reason: 'r' }, entry(COMPUTED));
    expect(extract(leftOut)).toEqual({ success: true, data: [auditOf(PLACED, { boundary: null, reason: 'r' }), auditOf(COMPUTED)] });
  });

  it('rejects output with no JSON array', () => {
    expect(errorOf('I could not audit the scenarios.')).toContain('JSON array');
    expect(errorOf('[{"featurePath": }]')).toContain('JSON');
  });

  it('rejects a non-array', () => {
    expect(errorOf(JSON.stringify(entry(PLACED)))).toContain('JSON array');
  });

  it('rejects an entry that is not an object', () => {
    expect(errorOf('[["features/regression/orders.feature"], "x"]')).toContain('Audit entry 1 is not an object');
  });

  it('rejects a boundary that is not a boundary name', () => {
    for (const boundary of ['Real Browser', 'cli ', '', 7]) expect(errorOf(answer(entry(PLACED, { boundary }), entry(COMPUTED)))).toContain('boundary');
  });

  it('rejects a recommendation other than keep or remove', () => {
    for (const recommendation of ['Keep', 'delete', null]) expect(errorOf(answer(entry(PLACED, { recommendation }), entry(COMPUTED)))).toContain('recommendation');
  });

  it('rejects a blank reason', () => {
    expect(errorOf(answer(entry(PLACED, { reason: ' \n ' }), entry(COMPUTED)))).toContain('Audit entry 1 has a blank reason');
  });

  it('rejects a coveringUnitTest that is neither string nor null', () => {
    for (const coveringUnitTest of [3, ['test/a.test.ts'], { file: 'x' }]) expect(errorOf(answer(entry(PLACED, { coveringUnitTest }), entry(COMPUTED)))).toContain('coveringUnitTest');
  });

  it('rejects an unknown scenario, a scenario answered twice and a missing scenario, naming it', () => {
    const stranger = { featurePath: 'features/regression/orders.feature', scenarioName: 'An order is lost' };
    expect(errorOf(answer(entry(PLACED), entry(COMPUTED), entry(stranger)))).toContain('"An order is lost" in features/regression/orders.feature');
    expect(errorOf(answer(entry(PLACED), entry(PLACED), entry(COMPUTED)))).toContain('more than once');
    expect(errorOf(answer(entry(PLACED)))).toContain('leaves out the scenario "An invoice total is computed"');
    expect(errorOf(answer(entry(PLACED), entry({ ...COMPUTED, featurePath: 'features/regression/orders.feature' })))).toContain('not one of the scenarios');
  });
});

describe('runRegressionAuditAgent', () => {
  beforeEach(() => {
    vi.mocked(runCommandAgent).mockReset();
  });

  it('runs /audit_regression_suite with the scenarios as one JSON argument, the schema and the given output file', async () => {
    vi.mocked(runCommandAgent).mockResolvedValue({ success: true, output: '[]', totalCostUsd: 0.2, parsed: [] });
    const withExtra = SCENARIOS.map((key) => ({ ...key, extra: 'not passed on' }));

    await runRegressionAuditAgent(withExtra, { logsDir: '/tmp/logs/abc-regression-audit', cwd: '/repo/.worktrees/chore-regression-audit', outputFileName: 'regression-audit-agent-2.jsonl' });

    const [config, options] = vi.mocked(runCommandAgent).mock.calls[0];
    expect(config).toMatchObject({ command: '/audit_regression_suite', agentName: 'Regression Suite Audit', outputFileName: 'regression-audit-agent-2.jsonl', outputSchema: regressionAuditSchema });
    expect(options).toEqual({ logsDir: '/tmp/logs/abc-regression-audit', cwd: '/repo/.worktrees/chore-regression-audit', args: JSON.stringify(SCENARIOS) });
    expect(config.extractOutput?.(answer(entry(PLACED), entry(COMPUTED)))).toEqual({ success: true, data: [auditOf(PLACED), auditOf(COMPUTED)] });
  });

  it('returns the parsed audits', async () => {
    const audits = [auditOf(PLACED), auditOf(COMPUTED)];
    vi.mocked(runCommandAgent).mockResolvedValue({ success: true, output: '[]', totalCostUsd: 0.2, parsed: audits });
    const result = await runRegressionAuditAgent(SCENARIOS, { logsDir: '/tmp/logs', outputFileName: 'regression-audit-agent-1.jsonl' });
    expect(result.audits).toEqual(audits);
    expect(result.success).toBe(true);
  });
});
