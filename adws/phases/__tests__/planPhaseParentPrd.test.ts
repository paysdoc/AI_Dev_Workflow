import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { AGENTS_STATE_DIR } from '../../core/config';
import { detectRecoveryState } from '../../core';
import { executePlanPhase } from '../planPhase';
import type { WorkflowConfig } from '../workflowInit';

const mockRunPlanAgent = vi.hoisted(() => vi.fn());

vi.mock('../../agents', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../agents')>()),
  runPlanAgent: mockRunPlanAgent,
}));

const ISSUE_NUMBER = 7;
const PRD_NUMBER = 42;
const PRD_FILE = `specs/parent-prd-${PRD_NUMBER}.md`;
const PRD_BODY = '## Dashboard\n\nThe dashboard shows how many widgets the store holds.';
const NAMING_THE_PRD = `## Parent PRD\n\n#${PRD_NUMBER}\n\n## What to build\n\nShow the widget count.`;

describe('executePlanPhase — the Parent PRD reaches the planner', () => {
  const adwId = `plan-prd-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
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

  function planConfig(body: string): WorkflowConfig {
    return {
      issueNumber: ISSUE_NUMBER,
      adwId,
      issue: { number: ISSUE_NUMBER, title: 'Test issue', body, state: 'open', author: 'tester', labels: [], comments: [], createdAt: '2026-01-01T00:00:00Z' },
      issueType: '/feature',
      worktreePath: worktree,
      logsDir: path.join(stateDir, 'logs'),
      orchestratorStatePath: stateDir,
      orchestratorName: 'orchestrator',
      recoveryState: detectRecoveryState([]),
      ctx: { issueNumber: ISSUE_NUMBER, adwId, issueType: '/feature' },
      branchName: 'feature-issue-7-parent-prd',
      repoContext: {
        repoId: { owner: 'acme', repo: 'widgets', platform: 'github' },
        issueTracker: { fetchIssue, commentOnIssue, moveToStatus: vi.fn().mockResolvedValue(true) },
      },
    } as unknown as WorkflowConfig;
  }

  const parentPrdPathGiven = (): unknown => mockRunPlanAgent.mock.calls[0].slice(-1)[0];

  beforeEach(() => {
    worktree = fs.mkdtempSync(path.join(os.tmpdir(), 'adw-plan-prd-'));
    stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adw-plan-prd-state-'));
    fetchIssue = vi.fn().mockResolvedValue({ number: PRD_NUMBER, title: 'PRD', body: PRD_BODY, state: 'CLOSED', labels: [], comments: [] });
    commentOnIssue = vi.fn();
    mockRunPlanAgent.mockReset();
    mockRunPlanAgent.mockImplementation(async () => {
      write(PLAN_FILE, '# Plan\n');
      return { success: true, output: 'plan written', totalCostUsd: 0, modelUsage: {} };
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

  it("hands the plan agent the path of the delivered Parent PRD, and the file holds the PRD issue's body", async () => {
    await executePlanPhase(planConfig(NAMING_THE_PRD));

    expect(mockRunPlanAgent).toHaveBeenCalledTimes(1);
    expect(parentPrdPathGiven()).toBe(PRD_FILE);
    expect(fs.readFileSync(path.join(worktree, PRD_FILE), 'utf-8')).toBe(PRD_BODY);
  });

  it('fetches nothing, posts no warning and gives the plan agent no path for an issue without a ## Parent PRD section', async () => {
    await executePlanPhase(planConfig('## What to build\n\nShow the widget count.'));

    expect(fetchIssue).not.toHaveBeenCalled();
    expect(commentOnIssue.mock.calls.filter(([, body]) => String(body).includes('Parent PRD'))).toEqual([]);
    expect(parentPrdPathGiven()).toBeUndefined();
    expect(fs.existsSync(path.join(worktree, 'specs/parent-prd-42.md'))).toBe(false);
  });

  it('posts one warning line and still runs the plan agent, without a path and without parking, when the section does not resolve', async () => {
    await executePlanPhase(planConfig('## Parent PRD\n\ndocs/prd/widget-dashboard.md\n\n## What to build\n\nShow the widget count.'));

    const warnings = commentOnIssue.mock.calls.filter(([, body]) => String(body).includes('Parent PRD not delivered'));
    expect(warnings).toHaveLength(1);
    expect(warnings[0][0]).toBe(ISSUE_NUMBER);
    expect(mockRunPlanAgent).toHaveBeenCalledTimes(1);
    expect(parentPrdPathGiven()).toBeUndefined();
    expect(fetchIssue).not.toHaveBeenCalled();
    expect(process.exit).not.toHaveBeenCalled();
  });

  it('fetches no Parent PRD when the plan already exists and the planner is skipped', async () => {
    write(PLAN_FILE, '# Plan from the earlier run\n');

    await executePlanPhase(planConfig(NAMING_THE_PRD));

    expect(mockRunPlanAgent).not.toHaveBeenCalled();
    expect(fetchIssue).not.toHaveBeenCalled();
  });
});
