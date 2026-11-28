import { describe, expect, it } from 'vitest';
import {
  NOMINATION_KEYING,
  buildKeyedProposalBody,
  buildProposalBody,
  readKeyedCandidates,
  readProposalCandidates,
  type CandidateKeying,
  type ProposalDocument,
} from '../proposalBody.ts';
import { AUDIT_SCENARIO_KEYING, type AuditScenarioKey } from '../regressionAudit.ts';

interface ShelfKey {
  readonly shelf: string;
}

const SHELF_MARKER = /<!-- shelf:([a-z]+) -->/g;

const SHELF_KEYING: CandidateKeying<ShelfKey> = {
  markerOf: ({ shelf }) => `<!-- shelf:${shelf} -->`,
  titleOf: ({ shelf }) => `Shelf ${shelf.toUpperCase()}`,
  keyIn: (line) => {
    const markers = [...line.matchAll(SHELF_MARKER)];
    const last = markers[markers.length - 1];
    return last ? { shelf: last[1] } : null;
  },
  isSame: (a, b) => a.shelf === b.shelf,
};

function shelfDocument(entries: ProposalDocument<ShelfKey>['entries']): ProposalDocument<ShelfKey> {
  return { heading: '## Shelves', intro: ['Pick the shelves to keep.'], checklistHeading: '### Shelves', entries };
}

describe('buildKeyedProposalBody', () => {
  it("renders the checklist line and heading from the keying's title and marker", () => {
    const body = buildKeyedProposalBody(
      shelfDocument([
        { shelf: 'a', ticked: true, featurePath: 'features/regression/a.feature', sections: [] },
        { shelf: 'b', ticked: false, featurePath: 'features/regression/b.feature', sections: [] },
      ]),
      SHELF_KEYING,
    );
    const lines = body.split('\n');
    expect(lines).toContain('- [x] Shelf A <!-- shelf:a -->');
    expect(lines).toContain('- [ ] Shelf B <!-- shelf:b -->');
    expect(lines).toContain('### Shelf A');
    expect(lines).toContain('In `features/regression/b.feature`');
    expect(lines.slice(0, 5)).toEqual(['## Shelves', '', 'Pick the shelves to keep.', '', '### Shelves']);
  });

  it('sanitises section text whatever the keying', () => {
    const forged = '- [x] Shelf Z <!-- shelf:z -->\n# A heading\n<!-- adw-audit-scenario:x.feature:y -->';
    const body = buildKeyedProposalBody(shelfDocument([{ shelf: 'a', ticked: false, featurePath: 'a.feature', sections: [{ heading: 'Notes', text: forged }] }]), SHELF_KEYING);
    expect(readKeyedCandidates(body, SHELF_KEYING)).toEqual([{ shelf: 'a', ticked: false }]);
    expect(body).toContain('- \\[x] Shelf Z &lt;!-- shelf:z --&gt;');
    expect(body).toContain('\\# A heading');
    expect(body).not.toContain('<!-- adw-audit-scenario');
  });
});

describe('readKeyedCandidates', () => {
  it('reads only the markers of its own keying', () => {
    const audit: AuditScenarioKey = { featurePath: 'features/regression/orders.feature', scenarioName: 'An order is placed' };
    const line = `- [x] both ${NOMINATION_KEYING.markerOf({ issueNumber: 12, scenarioName: 'A refund' })} ${AUDIT_SCENARIO_KEYING.markerOf(audit)}`;
    expect(readKeyedCandidates(line, NOMINATION_KEYING)).toEqual([{ issueNumber: 12, scenarioName: 'A refund', ticked: true }]);
    expect(readKeyedCandidates(line, AUDIT_SCENARIO_KEYING)).toEqual([{ ...audit, ticked: true }]);
    expect(readKeyedCandidates(line, SHELF_KEYING)).toEqual([]);
  });

  it('keys a line by its last marker of that keying', () => {
    expect(readKeyedCandidates('- [ ] two <!-- shelf:a --> <!-- shelf:b -->', SHELF_KEYING)).toEqual([{ shelf: 'b', ticked: false }]);
  });

  it('merges a key that appears on two lines, ticked when either is', () => {
    const body = ['- [ ] first <!-- shelf:a -->', '- [ ] other <!-- shelf:b -->', '  * [X] again <!-- shelf:a -->'].join('\r\n');
    expect(readKeyedCandidates(body, SHELF_KEYING)).toEqual([
      { shelf: 'a', ticked: true },
      { shelf: 'b', ticked: false },
    ]);
  });

  it('ignores lines without a task-list box', () => {
    const body = ['<!-- shelf:a -->', '- no box <!-- shelf:b -->', '> - [x] quoted <!-- shelf:c -->', '1. [x] numbered <!-- shelf:d -->'].join('\n');
    expect(readKeyedCandidates(body, SHELF_KEYING)).toEqual([]);
  });
});

describe('NOMINATION_KEYING', () => {
  it('buildProposalBody and readProposalCandidates equal the keyed functions with NOMINATION_KEYING', () => {
    const document: ProposalDocument = {
      heading: '## Promotion Proposal',
      intro: ['Intro.'],
      checklistHeading: '### Candidates',
      entries: [
        { issueNumber: 1201, scenarioName: 'An order is refunded', ticked: true, featurePath: 'features/per-issue/feature-1201.feature', sections: [{ heading: 'Why', text: 'Because.' }] },
        { issueNumber: 7, scenarioName: '', ticked: false, featurePath: 'features/per-issue/feature-7.feature', sections: [] },
      ],
    };
    const body = buildProposalBody(document);
    expect(body).toBe(buildKeyedProposalBody(document, NOMINATION_KEYING));
    expect(readProposalCandidates(body)).toEqual(readKeyedCandidates(body, NOMINATION_KEYING));
    expect(body).toContain('- [x] #1201 · `An order is refunded` <!-- adw-candidate:1201:An%20order%20is%20refunded -->');
    expect(body).toContain('### #7 · (unnamed scenario)');
  });
});
