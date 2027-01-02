import { describe, it, expect } from 'vitest';
import { parseParentPrdReference, ParentPrdReferenceStatus } from '../parentPrdReference';
import type { RepoIdentity } from '../../types/agentTypes';

const REPO: RepoIdentity = { owner: 'paysdoc', repo: 'AI_Dev_Workflow' };

const parse = (body: string) => parseParentPrdReference(body, REPO);

const underHeading = (section: string): string => `## Parent PRD\n\n${section}\n\n## What to build\n\nSomething.`;

const resolved = (issueNumber: number) => ({ status: ParentPrdReferenceStatus.Resolved, issueNumber });

describe('parseParentPrdReference — a reference that resolves', () => {
  it('returns the issue number for #N under ## Parent PRD', () => {
    expect(parse(underHeading('#1207'))).toEqual(resolved(1207));
  });

  it.each(['paysdoc/AI_Dev_Workflow#1207', 'PAYSDOC/ai_dev_workflow#1207'])(
    'returns the issue number for owner/repo#N naming this repository, whatever the case of owner and repo: %s',
    (reference) => {
      expect(parse(underHeading(reference))).toEqual(resolved(1207));
    },
  );
});

describe('parseParentPrdReference — no resolvable reference', () => {
  it('returns other_repository with the reference for owner/repo#N naming another repository', () => {
    expect(parse(underHeading('other/repo#5'))).toEqual({
      status: ParentPrdReferenceStatus.OtherRepository,
      reference: 'other/repo#5',
    });
  });

  it.each([
    ['a file path', 'docs/prd/foo.md'],
    ['a file path with a numeric anchor', '`docs/prd/foo.md#12-scope`'],
    ['an issue URL', 'https://github.com/paysdoc/AI_Dev_Workflow/issues/1207'],
    ['the template placeholder', 'Link to the PRD GitHub issue (`#<number>`) or the local PRD file path (`docs/prd/<filename>.md`).'],
    ['a number glued to a word', 'PRD#12'],
    ['issue zero', '#0'],
  ])('returns no_issue_reference for a section that names no issue: %s', (_label, section) => {
    expect(parse(underHeading(section))).toEqual({ status: ParentPrdReferenceStatus.NoIssueReference });
  });

  it.each([
    ['the heading directly followed by another', '## Parent PRD\n## What to build\n\nSomething.'],
    ['the heading as the last line', 'Text.\n\n## Parent PRD'],
    ['a section of whitespace only', '## Parent PRD\n\n   \n\t\n## What to build'],
    ['a section holding only an HTML comment', underHeading('<!-- #12 -->')],
  ])('returns empty_section for an empty section: %s', (_label, body) => {
    expect(parse(body)).toEqual({ status: ParentPrdReferenceStatus.EmptySection });
  });

  it.each([
    ['an empty body', ''],
    ['only other sections', '## What to build\n\nSomething about #12.'],
    ['a ### Parent PRD heading', '### Parent PRD\n\n#12'],
    ['a #N only under ## Blocked by', '## Blocked by\n\n#12'],
  ])('returns no_section for a body without the heading: %s', (_label, body) => {
    expect(parse(body)).toEqual({ status: ParentPrdReferenceStatus.NoSection });
  });
});

describe('parseParentPrdReference — only the first reference counts', () => {
  it('counts only the first reference: #12 before #13 gives 12', () => {
    expect(parse(underHeading('#12 and also #13'))).toEqual(resolved(12));
  });

  it('does not look past a first reference to another repository: other/repo#5 before #12 gives other_repository', () => {
    expect(parse(underHeading('other/repo#5 and #12'))).toEqual({
      status: ParentPrdReferenceStatus.OtherRepository,
      reference: 'other/repo#5',
    });
  });

  it('takes the issue number when the section names a file path and then #N', () => {
    expect(parse(underHeading('`docs/prd/foo.md` (#1207)'))).toEqual(resolved(1207));
  });
});

describe('parseParentPrdReference — the section and the heading', () => {
  it.each(['## What to build', '# Appendix'])(
    'ends the section at the next level-2 or level-1 heading, so a #N after %s does not count',
    (heading) => {
      expect(parse(`## Parent PRD\n\nsee below\n\n${heading}\n\n#12`)).toEqual({ status: ParentPrdReferenceStatus.NoIssueReference });
    },
  );

  it('keeps a ### subsection inside the section, so a #N under it counts', () => {
    expect(parse('## Parent PRD\n\n### Slice\n\n#12')).toEqual(resolved(12));
  });

  it('reads a CRLF body like an LF body', () => {
    expect(parse(underHeading('#12').replace(/\n/g, '\r\n'))).toEqual(resolved(12));
  });

  it('matches the heading whatever its case', () => {
    expect(parse('## parent prd\n\n#12')).toEqual(resolved(12));
  });

  it('ignores a heading or a reference inside an HTML comment', () => {
    expect(parse('<!--\n## Parent PRD\n\n#1\n-->\n\n## Parent PRD\n\n<!-- #2 -->\n#3')).toEqual(resolved(3));
    expect(parse('<!-- ## Parent PRD #4 -->\n\nSomething.')).toEqual({ status: ParentPrdReferenceStatus.NoSection });
  });

  it('reads the first ## Parent PRD section when the heading appears twice', () => {
    expect(parse('## Parent PRD\n\n#12\n\n## Parent PRD\n\n#13')).toEqual(resolved(12));
  });
});
