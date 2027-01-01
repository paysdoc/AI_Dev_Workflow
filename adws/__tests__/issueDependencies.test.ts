import { describe, it, expect, vi, beforeEach } from 'vitest';
import { extractDependencies, findOpenDependencies, parseDependencies, parseKeywordProximityDependencies, stripParentPrdSection } from '../triggers/issueDependencies';
import { runDependencyExtractionAgent } from '../agents/dependencyExtractionAgent';
import type { IssueTracker } from '@paysdoc/devplatform';

vi.mock('../agents/dependencyExtractionAgent', () => ({
  runDependencyExtractionAgent: vi.fn().mockResolvedValue({ success: false, dependencies: [] }),
}));

vi.mock('../core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../core')>();
  return { ...actual, log: vi.fn() };
});

const mockGetIssueState = vi.fn<(issueNumber: number) => string>();
const fakeTracker: Pick<IssueTracker, 'getIssueState'> = { getIssueState: mockGetIssueState };

const PARENT_PRD_ONLY_BODY = '## Parent PRD\n\n#1207\n\n## What to build\n\nStrip the section before extraction.\n\n## Blocked by\n\nNone - can start immediately\n';
const PARENT_PRD_WITH_BLOCKERS_BODY = '## Parent PRD\n\n#1207\n\n## Blocked by\n\n- #1208\n- #1210\n';
const LLM_FAILURE = { success: false, output: '', dependencies: [] };
const LLM_READS_PRD_AS_BLOCKER = { success: true, output: '[1207]', dependencies: [1207] };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(runDependencyExtractionAgent).mockResolvedValue(LLM_FAILURE);
});

describe('findOpenDependencies — fail-closed behavior', () => {
  it('treats a dep as OPEN when getIssueState throws', async () => {
    mockGetIssueState.mockImplementation((dep) => {
      throw new Error(`API rate limit for #${dep}`);
    });

    const result = await findOpenDependencies(
      'Blocked by #10',
      fakeTracker,
    );

    expect(result).toContain(10);
  });

  it('returns all deps as OPEN when all getIssueState calls throw', async () => {
    mockGetIssueState.mockImplementation(() => {
      throw new Error('GitHub API contention');
    });

    const result = await findOpenDependencies(
      'Blocked by #10 and blocked by #20',
      fakeTracker,
    );

    expect(result).toContain(10);
    expect(result).toContain(20);
  });

  it('only includes failed and OPEN deps when some calls succeed', async () => {
    mockGetIssueState.mockImplementation((dep) => {
      if (dep === 10) return 'CLOSED';
      if (dep === 20) throw new Error('API error');
      if (dep === 30) return 'OPEN';
      return 'CLOSED';
    });

    const result = await findOpenDependencies(
      'Blocked by #10, blocked by #20, and blocked by #30',
      fakeTracker,
    );

    expect(result).not.toContain(10);
    expect(result).toContain(20);
    expect(result).toContain(30);
  });

  it('returns empty array when all deps are CLOSED', async () => {
    mockGetIssueState.mockReturnValue('CLOSED');

    const result = await findOpenDependencies(
      'Blocked by #10 and blocked by #20',
      fakeTracker,
    );

    expect(result).toHaveLength(0);
  });

  it('returns empty array when no dependencies exist', async () => {
    const result = await findOpenDependencies(
      'This issue has no blockers.',
      fakeTracker,
    );

    expect(result).toHaveLength(0);
    expect(mockGetIssueState).not.toHaveBeenCalled();
  });
});

describe('stripParentPrdSection', () => {
  it('removes the section from its heading up to the next level-2 heading', () => {
    expect(stripParentPrdSection('## Parent PRD\n\n#1207\n\n## What to build\n\nStrip it.\n')).toBe('## What to build\n\nStrip it.\n');
  });

  it('removes a section that runs to the end of the body', () => {
    expect(stripParentPrdSection('## What to build\n\nStrip it.\n\n## Parent PRD\n\n#1207\n')).toBe('## What to build\n\nStrip it.\n\n');
  });

  it('ends the section at a level-1 heading', () => {
    expect(stripParentPrdSection('## Parent PRD\n\n#1207\n\n# Notes\n\nKept.\n')).toBe('# Notes\n\nKept.\n');
  });

  it('removes lower-level headings inside the section with it', () => {
    expect(stripParentPrdSection('## Parent PRD\n\n#1207\n\n### Blocked by\n\n#1208\n\n## What to build\n')).toBe('## What to build\n');
  });

  it.each(['## Parent PRD: #1207', '## parent prd', '## Parent PRD (docs/prd/strip.md)'])('removes the section whatever its heading line holds: %s', (headingLine) => {
    expect(stripParentPrdSection(`${headingLine}\n\n#1207\n\n## What to build\n`)).toBe('## What to build\n');
  });

  it('removes every Parent PRD section, so stripping twice changes nothing', () => {
    const result = stripParentPrdSection('## Parent PRD\n\n#1207\n\n## What to build\n\nStrip it.\n\n## Parent PRD\n\n#1300\n');

    expect(result).toBe('## What to build\n\nStrip it.\n\n');
    expect(stripParentPrdSection(result)).toBe(result);
  });

  it.each([
    'Blocked by #10\n\nSee also #11.\n',
    'Children name it under a `## Parent PRD` heading, as #1207.\n',
    '### Parent PRD\n\n#1207\n',
    '# Parent PRD\n\n#1207\n',
    '## Parent PRDs\n\n#1207\n',
    '',
  ])('returns a body without a "## Parent PRD" heading unchanged: %s', (body) => {
    expect(stripParentPrdSection(body)).toBe(body);
  });
});

describe('dependency parsers ignore the Parent PRD section', () => {
  it('parseDependencies reads a Blocked by section beside a Parent PRD section', () => {
    expect(parseDependencies(PARENT_PRD_WITH_BLOCKERS_BODY)).toEqual([1208, 1210]);
  });

  it('parseKeywordProximityDependencies ignores "after" and "requires" inside the Parent PRD section', () => {
    const body = '## Parent PRD\n\nSliced after review of #1207; requires #1207 for background.\n\n## What to build\n\nStrip it.\n';

    expect(parseKeywordProximityDependencies(body)).toEqual([]);
  });

  it('a keyword at the end of the Parent PRD section does not reach a reference in the next section', () => {
    const body = '## Parent PRD\n\n#1207, to be built after\n\n## What to build\n\nExtend the parser from #55.\n';

    expect(parseKeywordProximityDependencies(body)).toEqual([]);
  });

  it('a reference to the PRD Issue outside the section is still read', () => {
    expect(parseKeywordProximityDependencies('## Parent PRD\n\n#1207\n\n## Blocked by\n\n#1207\n')).toEqual([1207]);
  });
});

describe('extractDependencies with a Parent PRD section', () => {
  it('a reference under Parent PRD alone does not run the LLM extractor and yields no dependency', async () => {
    vi.mocked(runDependencyExtractionAgent).mockResolvedValue(LLM_READS_PRD_AS_BLOCKER);

    const result = await extractDependencies(PARENT_PRD_ONLY_BODY, 'logs', undefined, undefined, 9101);

    expect(result).toEqual([]);
    expect(runDependencyExtractionAgent).not.toHaveBeenCalled();
  });

  it('a Blocked by section beside a Parent PRD section yields its dependencies without the LLM extractor', async () => {
    const result = await extractDependencies(PARENT_PRD_WITH_BLOCKERS_BODY, 'logs', undefined, undefined, 9102);

    expect(result).toEqual([1208, 1210]);
    expect(runDependencyExtractionAgent).not.toHaveBeenCalled();
  });

  it('the LLM extractor receives the body without the Parent PRD section', async () => {
    vi.mocked(runDependencyExtractionAgent).mockResolvedValue({ success: true, output: '[55]', dependencies: [55] });

    const result = await extractDependencies('## Parent PRD\n\n#1207\n\n## What to build\n\nExtend the parser from #55.\n', 'logs', undefined, undefined, 9103);

    expect(result).toEqual([55]);
    expect(runDependencyExtractionAgent).toHaveBeenCalledOnce();
    expect(runDependencyExtractionAgent).toHaveBeenCalledWith('## What to build\n\nExtend the parser from #55.\n', 'logs', undefined, undefined);
  });

  it('a body without a Parent PRD section reaches the LLM extractor unchanged', async () => {
    const result = await extractDependencies('Related to #55 and #56.', 'logs', undefined, undefined, 9104);

    expect(result).toEqual([]);
    expect(runDependencyExtractionAgent).toHaveBeenCalledOnce();
    expect(runDependencyExtractionAgent).toHaveBeenCalledWith('Related to #55 and #56.', 'logs', undefined, undefined);
  });
});

describe('findOpenDependencies with a Parent PRD section', () => {
  beforeEach(() => {
    mockGetIssueState.mockReturnValue('OPEN');
    vi.mocked(runDependencyExtractionAgent).mockResolvedValue(LLM_READS_PRD_AS_BLOCKER);
  });

  it('does not defer on an open PRD Issue named under Parent PRD', async () => {
    const result = await findOpenDependencies(PARENT_PRD_ONLY_BODY, fakeTracker, 'logs', undefined, undefined, 9201);

    expect(result).toEqual([]);
    expect(mockGetIssueState).not.toHaveBeenCalled();
  });

  it('checks only the Blocked by dependencies, never the PRD Issue', async () => {
    const result = await findOpenDependencies(PARENT_PRD_WITH_BLOCKERS_BODY, fakeTracker, 'logs', undefined, undefined, 9202);

    expect(result).toEqual([1208, 1210]);
    expect(mockGetIssueState).not.toHaveBeenCalledWith(1207);
  });
});
