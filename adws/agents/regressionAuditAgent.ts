/**
 * The audit behind a Regression Suite audit: `/audit_regression_suite` traces each scenario of a batch from its step definitions
 * into the support code, says which Real Boundary it drives or that it runs in-process, names the unit test that already asserts
 * the same, and recommends keeping or removing it. Its answer is read back as exactly one audit per scenario, in scenario order.
 */

import { runCommandAgent, type CommandAgentConfig, type CommandAgentOptions, type ExtractionResult } from './commandAgent';
import type { AgentResult } from './claudeAgent';
import { parsedArray } from './proposalAnalysisAgent';
import { isBoundaryName } from '../core/boundaryList';
import { AUDIT_SCENARIO_KEYING, AuditRecommendation, type AuditScenarioKey, type ScenarioAudit } from '../promotion/regressionAudit';

type ExtractionFailure = Extract<ExtractionResult<never>, { success: false }>;

export interface RegressionAuditAgentOptions extends Omit<CommandAgentOptions, 'args'> {
  /** One per batch, so each batch keeps its own log. */
  readonly outputFileName: string;
}

export const regressionAuditSchema: Record<string, unknown> = {
  type: 'array',
  items: {
    type: 'object',
    required: ['featurePath', 'scenarioName', 'recommendation', 'reason'],
    properties: {
      featurePath: { type: 'string' },
      scenarioName: { type: 'string' },
      boundary: { type: ['string', 'null'], pattern: '^[a-z0-9]+(?:-[a-z0-9]+)*$', description: 'The Real Boundary the step code drives; null when it runs in-process' },
      coveringUnitTest: { type: ['string', 'null'], description: '<test file> — <test name>, or null' },
      recommendation: { type: 'string', enum: Object.values(AuditRecommendation) },
      reason: { type: 'string', minLength: 1 },
    },
    additionalProperties: false,
  },
  description: 'One audit per scenario of the batch, in the order the scenarios were given',
};

function failure(error: string): ExtractionFailure {
  return { success: false, error };
}

function describeKey({ featurePath, scenarioName }: AuditScenarioKey): string {
  return `${JSON.stringify(scenarioName)} in ${featurePath}`;
}

function isBoundaryOrNull(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && isBoundaryName(value));
}

function isTextOrNull(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isFilledText(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

function recommendationOf(value: unknown): AuditRecommendation | undefined {
  return Object.values(AuditRecommendation).find((recommendation) => recommendation === value);
}

/** A left-out `boundary` or `coveringUnitTest` reads as null, as does a blank `coveringUnitTest`. */
function auditAt(raw: unknown, position: number): ExtractionResult<ScenarioAudit> {
  const entry = `Audit entry ${position + 1}`;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return failure(`${entry} is not an object`);

  const { featurePath, scenarioName, boundary = null, coveringUnitTest = null, recommendation, reason } = raw as Record<string, unknown>;
  if (typeof featurePath !== 'string') return failure(`${entry} has a featurePath that is not a string`);
  if (typeof scenarioName !== 'string') return failure(`${entry} has a scenarioName that is not a string`);
  if (!isBoundaryOrNull(boundary)) return failure(`${entry} has a boundary that is neither null nor a boundary name: lowercase letters and digits in hyphen-separated runs`);
  if (!isTextOrNull(coveringUnitTest)) return failure(`${entry} has a coveringUnitTest that is neither a string nor null`);
  const verdict = recommendationOf(recommendation);
  if (verdict === undefined) return failure(`${entry} has a recommendation other than "keep" or "remove"`);
  if (!isFilledText(reason)) return failure(`${entry} has a blank reason`);

  const coveringTest = coveringUnitTest?.trim() || null;
  return { success: true, data: { featurePath, scenarioName, boundary, coveringUnitTest: coveringTest, recommendation: verdict, reason: reason.trim() } };
}

function isFailure<T>(result: ExtractionResult<T>): result is ExtractionFailure {
  return !result.success;
}

function validatedAudits(entries: readonly unknown[]): ExtractionResult<readonly ScenarioAudit[]> {
  const results = entries.map(auditAt);
  const invalid = results.find(isFailure);
  if (invalid) return invalid;
  return { success: true, data: results.flatMap((result) => (result.success ? [result.data] : [])) };
}

/** Exactly one audit per scenario, about no other scenario, returned in scenario order. */
function inScenarioOrder(audits: readonly ScenarioAudit[], scenarios: readonly AuditScenarioKey[]): ExtractionResult<ScenarioAudit[]> {
  const { isSame } = AUDIT_SCENARIO_KEYING;
  const stranger = audits.find((audit) => !scenarios.some((scenario) => isSame(scenario, audit)));
  if (stranger) return failure(`The audit names ${describeKey(stranger)}, which is not one of the scenarios given`);

  const auditsOf = (scenario: AuditScenarioKey): readonly ScenarioAudit[] => audits.filter((audit) => isSame(audit, scenario));
  const twice = scenarios.find((scenario) => auditsOf(scenario).length > 1);
  if (twice) return failure(`The audit covers the scenario ${describeKey(twice)} more than once`);
  const missing = scenarios.find((scenario) => auditsOf(scenario).length === 0);
  if (missing) return failure(`The audit leaves out the scenario ${describeKey(missing)}`);

  return { success: true, data: scenarios.flatMap(auditsOf) };
}

/** Never throws: every problem with the answer comes back as the error `/correct_output` is retried with. */
export function extractRegressionAudits(scenarios: readonly AuditScenarioKey[]): (output: string) => ExtractionResult<ScenarioAudit[]> {
  return (output) => {
    const parsed = parsedArray(output);
    if (!parsed.success) return parsed;
    const audits = validatedAudits(parsed.data);
    if (!audits.success) return audits;
    return inScenarioOrder(audits.data, scenarios);
  };
}

export async function runRegressionAuditAgent(
  scenarios: readonly AuditScenarioKey[],
  { outputFileName, ...options }: RegressionAuditAgentOptions,
): Promise<AgentResult & { audits: ScenarioAudit[] }> {
  const config: CommandAgentConfig<ScenarioAudit[]> = {
    command: '/audit_regression_suite',
    agentName: 'Regression Suite Audit',
    outputFileName,
    extractOutput: extractRegressionAudits(scenarios),
    outputSchema: regressionAuditSchema,
  };
  const args = JSON.stringify(scenarios.map(({ featurePath, scenarioName }) => ({ featurePath, scenarioName })));
  const result = await runCommandAgent(config, { ...options, args });
  return { ...result, audits: result.parsed };
}
