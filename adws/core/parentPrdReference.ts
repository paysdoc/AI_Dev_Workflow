import { stripHtmlComments } from './markdownSections';
import { sameRepoIdentity } from './repoIdentityCrossCheck';
import type { RepoIdentity } from '../types/agentTypes';

export enum ParentPrdReferenceStatus {
  Resolved = 'resolved',
  NoSection = 'no_section',
  EmptySection = 'empty_section',
  NoIssueReference = 'no_issue_reference',
  OtherRepository = 'other_repository',
}

export type ParentPrdReference =
  | { readonly status: ParentPrdReferenceStatus.Resolved; readonly issueNumber: number }
  | { readonly status: ParentPrdReferenceStatus.OtherRepository; readonly reference: string }
  | {
      readonly status:
        | ParentPrdReferenceStatus.NoSection
        | ParentPrdReferenceStatus.EmptySection
        | ParentPrdReferenceStatus.NoIssueReference;
    };

const PARENT_PRD_HEADING = /^##[ \t]+parent prd[ \t]*$/i;
const SECTION_END_HEADING = /^#{1,2}(?:[ \t]|$)/;
// `#N` or `owner/repo#N`, never the inside of a longer token such as a path, a URL fragment, `abc#12` or `#12abc`.
const ISSUE_REFERENCE = /(?<![\w./#-])(?:([\w.-]+)\/([\w.-]+))?#([1-9]\d*)(?![\w-])/;

function parentPrdSection(issueBody: string): string | null {
  const lines = stripHtmlComments(issueBody).split(/\r?\n/);
  const headingAt = lines.findIndex((line) => PARENT_PRD_HEADING.test(line));
  if (headingAt === -1) return null;

  const below = lines.slice(headingAt + 1);
  const end = below.findIndex((line) => SECTION_END_HEADING.test(line));
  return below.slice(0, end === -1 ? undefined : end).join('\n');
}

/** Reads the first issue reference under `## Parent PRD`. `repo` is read only for a reference carrying an `owner/repo` prefix. */
export function parseParentPrdReference(issueBody: string, repo: RepoIdentity): ParentPrdReference {
  const section = parentPrdSection(issueBody);
  if (section === null) return { status: ParentPrdReferenceStatus.NoSection };
  if (section.trim() === '') return { status: ParentPrdReferenceStatus.EmptySection };

  const match = ISSUE_REFERENCE.exec(section);
  if (!match) return { status: ParentPrdReferenceStatus.NoIssueReference };

  const [reference, owner, name, digits] = match;
  if (owner !== undefined && !sameRepoIdentity({ owner, repo: name }, repo)) {
    return { status: ParentPrdReferenceStatus.OtherRepository, reference };
  }
  return { status: ParentPrdReferenceStatus.Resolved, issueNumber: Number(digits) };
}
