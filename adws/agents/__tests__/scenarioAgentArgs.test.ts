import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Issue } from '@paysdoc/devplatform';

vi.mock('../claudeAgent', () => ({
  runClaudeAgentWithCommand: vi.fn(),
}));

import { runScenarioAgent } from '../scenarioAgent';
import { runClaudeAgentWithCommand } from '../claudeAgent';

const mockRunClaudeAgent = vi.mocked(runClaudeAgentWithCommand);

const LOGS_DIR = '/tmp/adw-scenario-agent-logs';
const PRD_FILE = 'specs/parent-prd-42.md';

const ISSUE: Issue = {
  id: 'I_7',
  number: 7,
  title: 'Test issue',
  body: "## What to build\n\nShow the widget count, as the Parent PRD's section \"Dashboard\" describes.",
  state: 'OPEN',
  author: 'tester',
  labels: [],
  comments: [],
  createdAt: '2026-01-01T00:00:00Z',
  url: 'https://github.com/acme/widgets/issues/7',
};

const startedWith = (): unknown => mockRunClaudeAgent.mock.calls[0][1];

beforeEach(() => {
  vi.clearAllMocks();
  mockRunClaudeAgent.mockResolvedValue({ success: true, output: '' });
});

describe('runScenarioAgent — the arguments /scenario_writer is started with', () => {
  it('starts /scenario_writer with the issue number, the ADW ID, the issue JSON and the Parent PRD path, in that order', async () => {
    await runScenarioAgent(ISSUE, LOGS_DIR, undefined, undefined, 'abc123', undefined, undefined, PRD_FILE);

    expect(mockRunClaudeAgent.mock.calls[0][0]).toBe('/scenario_writer');
    expect(startedWith()).toEqual(['7', 'abc123', expect.stringContaining('"number":7'), PRD_FILE]);
  });

  it('passes an empty fourth argument, never a missing one, when no Parent PRD was delivered', async () => {
    await runScenarioAgent(ISSUE, LOGS_DIR, undefined, undefined, 'abc123');

    expect(startedWith()).toEqual(['7', 'abc123', expect.stringContaining('"number":7'), '']);
  });
});
