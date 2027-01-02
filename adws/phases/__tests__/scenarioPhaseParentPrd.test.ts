import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { AGENTS_STATE_DIR } from '../../core/config';
import { detectRecoveryState, type RecoveryState } from '../../core';
import { executePlanPhase } from '../planPhase';
import { executeScenarioPhase } from '../scenarioPhase';
import { executeAlignmentPhase } from '../alignmentPhase';
import type { WorkflowConfig } from '../workflowInit';

const mocks = vi.hoisted(() => ({
  runPlanAgent: vi.fn(),
  runScenarioAgent: vi.fn(),
  runAlignmentAgent: vi.fn(),
}));

vi.mock('../../agents', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../agents')>()),
  runPlanAgent: mocks.runPlanAgent,
  runScenarioAgent: mocks.runScenarioAgent,
  runAlignmentAgent: mocks.runAlignmentAgent,
}));

const ISSUE_NUMBER = 7;
const PRD_NUMBER = 42;
const PRD_FILE = `specs/parent-prd-${PRD_NUMBER}.md`;
const PRD_BODY = '## Dashboard\n\nThe dashboard shows how many widgets the store holds.';
const NAMING_THE_PRD = `## Parent PRD\n\n#${PRD_NUMBER}\n\n## What to build\n\nShow the widget count.`;

interface ConfigOverrides {
  readonly labels?: readonly string[];
  readonly recoveryState?: RecoveryState;
}

describe('executeScenarioPhase — the Parent PRD reaches the scenario agent', () => {
  const adwId = `scenario-prd-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
  const PLAN_FILE = `specs/issue-${ISSUE_NUMBER}-adw-${adwId}-sdlc_planner-plan.md`;

  let worktree: string;
  let stateDir: string;
  let fetchIssue: ReturnType<typeof vi.fn>;
  let commentOnIssue: ReturnType<typeof vi.fn>;

  function write(relativePath: string, contents: string): void {
    const absolute = path.join(worktree, relativePath);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, contents, 'utf-8');
  }

  function phaseConfig(body: string, overrides: ConfigOverrides = {}): WorkflowConfig {
    return {
      issueNumber: ISSUE_NUMBER,
      adwId,
      issue: { number: ISSUE_NUMBER, title: 'Test issue', body, state: 'open', author: 'tester', labels: overrides.labels ?? [], comments: [], createdAt: '2026-01-01T00:00:00Z' },
      issueType: '/feature',
      worktreePath: worktree,
      logsDir: path.join(stateDir, 'logs'),
      orchestratorStatePath: stateDir,
      orchestratorName: 'orchestrator',
      recoveryState: overrides.recoveryState ?? detectRecoveryState([]),
      ctx: { issueNumber: ISSUE_NUMBER, adwId, issueType: '/feature' },
      branchName: 'feature-issue-7-parent-prd',
      repoContext: {
        repoId: { owner: 'acme', repo: 'widgets', platform: 'github' },
        issueTracker: { fetchIssue, commentOnIssue, moveToStatus: vi.fn().mockResolvedValue(true) },
      },
    } as unknown as WorkflowConfig;
  }

  const runBothPhases = (config: WorkflowConfig) => Promise.all([executePlanPhase(config), executeScenarioPhase(config)]);
  const planPathGiven = (): unknown => mocks.runPlanAgent.mock.calls[0].slice(-1)[0];
  const scenarioPathGiven = (): unknown => mocks.runScenarioAgent.mock.calls[0].slice(-1)[0];
  const parentPrdWarnings = (): unknown[] => commentOnIssue.mock.calls.filter(([, body]) => String(body).includes('Parent PRD not delivered'));

  beforeEach(() => {
    worktree = fs.mkdtempSync(path.join(os.tmpdir(), 'adw-scenario-prd-'));
    stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adw-scenario-prd-state-'));
    fetchIssue = vi.fn().mockResolvedValue({ number: PRD_NUMBER, title: 'PRD', body: PRD_BODY, state: 'CLOSED', labels: [], comments: [] });
    commentOnIssue = vi.fn();
    mocks.runPlanAgent.mockReset().mockImplementation(async () => {
      write(PLAN_FILE, '# Plan\n');
      return { success: true, output: 'plan written', totalCostUsd: 0, modelUsage: {} };
    });
    mocks.runScenarioAgent.mockReset().mockImplementation(async () => {
      write(`features/feature-${ISSUE_NUMBER}.feature`, `@adw-${ISSUE_NUMBER}\nFeature: widget count\n`);
      return { success: true, output: 'scenarios written', totalCostUsd: 0, modelUsage: {} };
    });
    mocks.runAlignmentAgent.mockReset().mockResolvedValue({
      success: true,
      output: 'aligned',
      totalCostUsd: 0,
      modelUsage: {},
      alignmentResult: { aligned: true, warnings: [], changes: [], summary: 'aligned' },
    });
    vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`process.exit(${String(code)})`);
    });
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(path.join(AGENTS_STATE_DIR, adwId), { recursive: true, force: true });
    fs.rmSync(worktree, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  });

  it("hands the scenario agent the path of the delivered Parent PRD, and the file holds the PRD issue's body", async () => {
    await executeScenarioPhase(phaseConfig(NAMING_THE_PRD));

    expect(mocks.runScenarioAgent).toHaveBeenCalledTimes(1);
    expect(scenarioPathGiven()).toBe(PRD_FILE);
    expect(fs.readFileSync(path.join(worktree, PRD_FILE), 'utf-8')).toBe(PRD_BODY);
  });

  it('fetches the PRD issue once for the plan and scenario phases of one config and hands both agents the same path', async () => {
    await runBothPhases(phaseConfig(NAMING_THE_PRD));

    expect(fetchIssue).toHaveBeenCalledTimes(1);
    expect(planPathGiven()).toBe(PRD_FILE);
    expect(scenarioPathGiven()).toBe(PRD_FILE);
  });

  it('fetches nothing, posts no warning and gives the scenario agent no path for an issue without a ## Parent PRD section', async () => {
    await executeScenarioPhase(phaseConfig('## What to build\n\nShow the widget count.'));

    expect(fetchIssue).not.toHaveBeenCalled();
    expect(parentPrdWarnings()).toEqual([]);
    expect(mocks.runScenarioAgent).toHaveBeenCalledTimes(1);
    expect(scenarioPathGiven()).toBeUndefined();
  });

  it.each([
    ['a section that names no issue', '## Parent PRD\n\ndocs/prd/widget-dashboard.md\n\n## What to build\n\nShow the widget count.'],
    ['an issue that cannot be fetched', NAMING_THE_PRD],
  ])('posts one warning for both phases and runs both agents without a path when the Parent PRD does not resolve: %s', async (_label, body) => {
    fetchIssue.mockRejectedValue(new Error('Failed to fetch issue #42: not found'));

    await runBothPhases(phaseConfig(body));

    expect(parentPrdWarnings()).toHaveLength(1);
    expect(mocks.runPlanAgent).toHaveBeenCalledTimes(1);
    expect(mocks.runScenarioAgent).toHaveBeenCalledTimes(1);
    expect(planPathGiven()).toBeUndefined();
    expect(scenarioPathGiven()).toBeUndefined();
  });

  it('hands the scenario agent the path when the plan already exists and the planner is skipped', async () => {
    write(PLAN_FILE, '# Plan from the earlier run\n');

    await runBothPhases(phaseConfig(NAMING_THE_PRD));

    expect(mocks.runPlanAgent).not.toHaveBeenCalled();
    expect(fetchIssue).toHaveBeenCalledTimes(1);
    expect(scenarioPathGiven()).toBe(PRD_FILE);
  });

  it.each<[string, ConfigOverrides]>([
    ['an adw:none label', { labels: ['adw:none'] }],
    ['a completed plan_aligning stage', { recoveryState: { ...detectRecoveryState([]), canResume: true, lastCompletedStage: 'plan_aligning' } }],
  ])('delivers nothing when the scenario phase is skipped: %s', async (_label, overrides) => {
    await executeScenarioPhase(phaseConfig(NAMING_THE_PRD, overrides));

    expect(mocks.runScenarioAgent).not.toHaveBeenCalled();
    expect(fetchIssue).not.toHaveBeenCalled();
    expect(commentOnIssue).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(worktree, PRD_FILE))).toBe(false);
  });

  it('leaves no Parent PRD path on the workflow config', async () => {
    const config = phaseConfig(NAMING_THE_PRD);

    await runBothPhases(config);

    expect(scenarioPathGiven()).toBe(PRD_FILE);
    expect(JSON.stringify(config)).not.toContain(PRD_FILE);
  });

  it('gives the alignment agent no Parent PRD path', async () => {
    const config = phaseConfig(NAMING_THE_PRD);
    await runBothPhases(config);

    await executeAlignmentPhase(config);

    expect(mocks.runAlignmentAgent).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(mocks.runAlignmentAgent.mock.calls[0])).not.toContain(PRD_FILE);
  });
});
