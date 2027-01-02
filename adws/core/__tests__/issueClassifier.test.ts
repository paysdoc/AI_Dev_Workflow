import { describe, it, expect, vi, beforeEach } from 'vitest';
import { VALID_ISSUE_TYPES, OPT_OUT_ANSWER } from '../../types/issueTypes';

vi.mock('../../agents/claudeAgent', async () => {
  const { AuthRequiredError: ARE, RateLimitError: RLE } = await import('../../types/agentTypes');
  return {
    runClaudeAgentWithCommand: vi.fn(),
    AuthRequiredError: ARE,
    RateLimitError: RLE,
  };
});

import { runClaudeAgentWithCommand } from '../../agents/claudeAgent';
import { classifyGitHubIssue, classifyIssueForTrigger, parseClassifierAnswer } from '../issueClassifier';
import type { ClassifyIssueForTriggerDeps, ClassifiableIssue } from '../issueClassifier';

const mockRunAgent = vi.mocked(runClaudeAgentWithCommand);

function makeClassifiableIssue(overrides?: Partial<ClassifiableIssue>): ClassifiableIssue {
  return {
    number: 576,
    title: 'durable unit-test gate for adw.yml',
    body: 'Issue about ADW configuration — adw.yml bootstrap and unit-test coverage.',
    labels: [],
    comments: [],
    ...overrides,
  };
}

beforeEach(() => {
  mockRunAgent.mockReset();
});

describe('VALID_ISSUE_TYPES domain invariant', () => {
  it('equals exactly the four real workflow types', () => {
    expect([...VALID_ISSUE_TYPES]).toEqual(['/chore', '/bug', '/feature', '/pr_review']);
  });

  it('does not contain /adw_init', () => {
    expect(VALID_ISSUE_TYPES).not.toContain('/adw_init');
  });

  it('does not contain the Opt-Out answer', () => {
    expect(VALID_ISSUE_TYPES).not.toContain(OPT_OUT_ANSWER);
  });
});

describe('parseClassifierAnswer', () => {
  it.each(['/chore', '/bug', '/feature', '/pr_review'])('maps each Issue Type answer to that Issue Type: %s', (answer) => {
    expect(parseClassifierAnswer(answer)).toBe(answer);
  });

  it('maps the Opt-Out answer to OPT_OUT_ANSWER', () => {
    expect(parseClassifierAnswer('/opt_out')).toBe(OPT_OUT_ANSWER);
  });

  it('reads the Opt-Out answer after reasoning prose', () => {
    const output = 'I reviewed the issue. It is a PRD rather than a request for work, so the appropriate ADW classification is:\n\n/opt_out';

    expect(parseClassifierAnswer(output)).toBe(OPT_OUT_ANSWER);
  });

  it('the last answer wins: a mentioned /opt_out followed by a final /feature is /feature', () => {
    const output = 'This is not a case for /opt_out, since the issue asks for a new export button:\n\n/feature';

    expect(parseClassifierAnswer(output)).toBe('/feature');
  });

  it('the last answer wins: a mentioned /bug followed by a final /opt_out is the Opt-Out', () => {
    const output = 'At first this reads like a /bug report, but its first line says ADW must not work it:\n\n/opt_out';

    expect(parseClassifierAnswer(output)).toBe(OPT_OUT_ANSWER);
  });

  it.each([
    ['the retired 0 answer', '0'],
    ['empty output', ''],
    ['prose naming no answer', 'I cannot decide which command fits this issue.'],
    ['/adw_init alone', '/adw_init'],
  ])('returns null for %s', (_case, output) => {
    expect(parseClassifierAnswer(output)).toBeNull();
  });
});

describe('classifyGitHubIssue', () => {
  const agentAnswers = (output: string, success = true) => mockRunAgent.mockResolvedValue({ success, output });
  const featureFallback = { outcome: 'issue_type', issueType: '/feature', success: false };

  it('an explicit Opt-Out answer produces an Opt-Out outcome with no Issue Type', async () => {
    agentAnswers('/opt_out');

    const result = await classifyGitHubIssue(makeClassifiableIssue());

    expect(result).toEqual({ outcome: 'opt_out', success: true });
    expect(result.issueType).toBeUndefined();
  });

  it.each(['/chore', '/bug', '/feature', '/pr_review'])('each Issue Type answer still produces that Issue Type: %s', async (issueType) => {
    agentAnswers(issueType);

    const result = await classifyGitHubIssue(makeClassifiableIssue());

    expect(result).toEqual({ outcome: 'issue_type', issueType, success: true });
  });

  it('the retired 0 answer falls back to /feature with success false', async () => {
    agentAnswers('0');

    expect(await classifyGitHubIssue(makeClassifiableIssue())).toEqual(featureFallback);
  });

  it('unparseable output falls back to /feature with success false', async () => {
    agentAnswers('I cannot decide which command fits this issue.');

    expect(await classifyGitHubIssue(makeClassifiableIssue())).toEqual(featureFallback);
  });

  it('a failed classifier agent falls back to /feature with success false', async () => {
    agentAnswers('', false);

    expect(await classifyGitHubIssue(makeClassifiableIssue())).toEqual(featureFallback);
  });

  it('a failed classifier agent whose partial output names /opt_out still falls back to /feature, not an Opt-Out', async () => {
    agentAnswers('/opt_out', false);

    expect(await classifyGitHubIssue(makeClassifiableIssue())).toEqual(featureFallback);
  });
});

describe('classifyIssueForTrigger', () => {
  const optOut = { outcome: 'opt_out' as const, success: true as const };
  const adwIdComment = (adwId: string): ClassifiableIssue['comments'][number] => ({
    id: adwId,
    body: `**ADW ID:** \`${adwId}\``,
    author: 'adw',
    createdAt: new Date(0).toISOString(),
  });
  const depsFor = (issue: ClassifiableIssue, classifyWith?: ClassifyIssueForTriggerDeps['classifyWith']): ClassifyIssueForTriggerDeps => ({
    fetchIssue: vi.fn().mockResolvedValue(issue),
    classifyWith,
  });

  it('a single classification label wins over an issue that is evidently a PRD: the classifier is not called', async () => {
    const issue = makeClassifiableIssue({
      title: 'PRD: Reporting',
      body: 'Not for ADW to implement: this Issue is a PRD.',
      labels: ['adw:feature'],
    });
    const classifyWith = vi.fn().mockResolvedValue(optOut);

    const result = await classifyIssueForTrigger(issue.number, depsFor(issue, classifyWith));

    expect(result).toEqual({ outcome: 'issue_type', issueType: '/feature', success: true, issueTitle: issue.title });
    expect(classifyWith).not.toHaveBeenCalled();
  });

  it('an unlabelled issue whose classifier answers Opt-Out yields an Opt-Out with the issue title and no adwId, even when a comment carries an ADW ID', async () => {
    const issue = makeClassifiableIssue({ comments: [adwIdComment('abc123')] });

    const result = await classifyIssueForTrigger(issue.number, depsFor(issue, vi.fn().mockResolvedValue(optOut)));

    expect(result).toEqual({ outcome: 'opt_out', success: true, issueTitle: issue.title });
    expect(result.adwId).toBeUndefined();
  });

  it('an Issue Type result still recovers the newest adwId from the issue comments', async () => {
    const issue = makeClassifiableIssue({ comments: [adwIdComment('older-run'), adwIdComment('newer-run')] });

    const result = await classifyIssueForTrigger(issue.number, depsFor(issue, vi.fn().mockResolvedValue({ issueType: '/bug', success: true })));

    expect(result.issueType).toBe('/bug');
    expect(result.adwId).toBe('newer-run');
  });

  it('through the default classifier, an agent answering /opt_out yields an Opt-Out', async () => {
    mockRunAgent.mockResolvedValue({ success: true, output: '/opt_out' });
    const issue = makeClassifiableIssue();

    const result = await classifyIssueForTrigger(issue.number, depsFor(issue));

    expect(result.outcome).toBe('opt_out');
  });

  it('a fetch failure falls back to /feature with success false', async () => {
    const deps: ClassifyIssueForTriggerDeps = { fetchIssue: vi.fn().mockRejectedValue(new Error('gh failed')) };

    const result = await classifyIssueForTrigger(576, deps);

    expect(result).toEqual({ outcome: 'issue_type', issueType: '/feature', success: false });
  });
});

describe('classifyIssueForTrigger — adw:* label override', () => {
  it('single adw:bug label deterministically resolves to /bug without calling the LLM', async () => {
    const issue = makeClassifiableIssue({ number: 618, title: 'fix: some bug', labels: ['adw:bug'] });
    const mockFetchIssue = vi.fn().mockResolvedValue(issue);
    const mockClassify = vi.fn();
    const deps: ClassifyIssueForTriggerDeps = { fetchIssue: mockFetchIssue, classifyWith: mockClassify };

    const result = await classifyIssueForTrigger(618, deps);

    expect(result.issueType).toBe('/bug');
    expect(result.success).toBe(true);
    expect(result.issueTitle).toBe(issue.title);
    expect(mockClassify).not.toHaveBeenCalled();
  });

  it('conflicting adw:bug + adw:feature labels fall through to the LLM', async () => {
    const issue = makeClassifiableIssue({
      number: 619,
      title: 'ambiguous issue',
      labels: ['adw:bug', 'adw:feature'],
    });
    const mockFetchIssue = vi.fn().mockResolvedValue(issue);
    const mockClassify = vi.fn().mockResolvedValue({ issueType: '/feature', success: true });
    const deps: ClassifyIssueForTriggerDeps = { fetchIssue: mockFetchIssue, classifyWith: mockClassify };

    const result = await classifyIssueForTrigger(619, deps);

    expect(mockClassify).toHaveBeenCalledTimes(1);
    expect(result.issueType).toBe('/feature');
  });

  it('no adw:* labels fall through to the LLM', async () => {
    const issue = makeClassifiableIssue({ number: 620, title: 'unlabelled issue', labels: [] });
    const mockFetchIssue = vi.fn().mockResolvedValue(issue);
    const mockClassify = vi.fn().mockResolvedValue({ issueType: '/chore', success: true });
    const deps: ClassifyIssueForTriggerDeps = { fetchIssue: mockFetchIssue, classifyWith: mockClassify };

    const result = await classifyIssueForTrigger(620, deps);

    expect(mockClassify).toHaveBeenCalledTimes(1);
    expect(result.issueType).toBe('/chore');
  });

  it('adw:none on the fetched issue is an Opt-Out with the issue title, and the classifier is not called', async () => {
    const issue = makeClassifiableIssue({ number: 621, title: 'opted out issue', labels: ['adw:none'] });
    const mockClassify = vi.fn();
    const deps: ClassifyIssueForTriggerDeps = { fetchIssue: vi.fn().mockResolvedValue(issue), classifyWith: mockClassify };

    const result = await classifyIssueForTrigger(621, deps);

    expect(result).toEqual({ outcome: 'opt_out', success: true, issueTitle: issue.title });
    expect(mockClassify).not.toHaveBeenCalled();
  });

  it('adw:none beside a classification label is an Opt-Out, and the classifier is not called', async () => {
    const issue = makeClassifiableIssue({ number: 622, title: 'opted out bug', labels: ['adw:none', 'adw:bug'] });
    const mockClassify = vi.fn();
    const deps: ClassifyIssueForTriggerDeps = { fetchIssue: vi.fn().mockResolvedValue(issue), classifyWith: mockClassify };

    const result = await classifyIssueForTrigger(622, deps);

    expect(result).toEqual({ outcome: 'opt_out', success: true, issueTitle: issue.title });
    expect(mockClassify).not.toHaveBeenCalled();
  });
});

describe('classifyGitHubIssue — /adw_init safety', () => {
  it('degrades to /feature when agent output contains only /adw_init', async () => {
    mockRunAgent.mockResolvedValue({
      success: true,
      output: '/adw_init',
    });
    const result = await classifyGitHubIssue(makeClassifiableIssue());
    expect(result.issueType).toBe('/feature');
    expect(result.issueType).not.toBe('/adw_init');
  });

  it('resolves to /bug when output has /bug before a trailing /adw_init', async () => {
    mockRunAgent.mockResolvedValue({
      success: true,
      output: 'this looks like /bug, not /adw_init',
    });
    const result = await classifyGitHubIssue(makeClassifiableIssue());
    expect(result.issueType).toBe('/bug');
  });
});
