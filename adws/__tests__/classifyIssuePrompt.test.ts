import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'url';
import * as fs from 'fs';
import * as path from 'path';
import { OPT_OUT_ANSWER, VALID_ISSUE_TYPES } from '../types/issueTypes';

/**
 * `classify_issue.md` is a prompt, so only its text makes the classifier answer `OPT_OUT_ANSWER`, which the parser reads
 * as an Opt-Out. These tests pin that answer and the only two conditions for it.
 */
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const PROMPT_PATH = path.join(REPO_ROOT, '.claude/commands/classify_issue.md');

const lines = fs.readFileSync(PROMPT_PATH, 'utf-8').split('\n');

/** From a heading up to the next heading of the same or a higher level, or the end of the prompt. */
function section(heading: string): string {
  const level = heading.match(/^#+/)?.[0].length ?? 0;
  const start = lines.findIndex((line) => line.trim() === heading);
  expect(start, `the prompt has a "${heading}" section`).toBeGreaterThanOrEqual(0);
  const end = lines.findIndex((line, index) => index > start && new RegExp(`^#{1,${level}} `).test(line));
  return lines.slice(start, end === -1 ? undefined : end).join('\n');
}

const mapping = section('## Command Mapping');
const mappingLines = mapping.split('\n');
const optOutBullet = `- Respond with \`${OPT_OUT_ANSWER}\``;

/** The Opt-Out bullet with its indented lines: up to the next bullet or blank line. */
function optOutBlock(): string[] {
  const start = mappingLines.findIndex((line) => line.startsWith(optOutBullet));
  expect(start, `the mapping has a bullet that answers ${OPT_OUT_ANSWER}`).toBeGreaterThanOrEqual(0);
  const end = mappingLines.findIndex((line, index) => index > start && !line.startsWith('  '));
  return mappingLines.slice(start, end === -1 ? undefined : end);
}

describe('classify_issue.md names one Opt-Out answer with two conditions', () => {
  it("names exactly one Opt-Out answer, the parser's OPT_OUT_ANSWER", () => {
    expect(mappingLines.filter((line) => line.startsWith(optOutBullet))).toHaveLength(1);
  });

  it('names the first condition: the issue states that ADW must not work it', () => {
    expect(optOutBlock().join('\n')).toContain('The issue states that ADW must not work it.');
  });

  it('names the second condition: the issue is evidently a PRD, with the PRD Issue convention as the clearest case', () => {
    const block = optOutBlock().join('\n');

    expect(block).toContain('evidently a PRD');
    expect(block).toContain('`PRD: <name>`');
    expect(block).toContain('`Not for ADW to implement: this Issue is a PRD.`');
  });

  it('names exactly two conditions for the Opt-Out', () => {
    expect(optOutBlock().filter((line) => /^\s+\d+\. /.test(line))).toHaveLength(2);
  });

  it('says an issue the classifier cannot place is still work', () => {
    expect(mapping).toContain('An issue you cannot place is still work.');
    expect(mapping).toMatch(/with `\/feature` when none is closer/);
  });

  it('says mentioning or quoting the convention is not a declaration', () => {
    expect(mapping).toContain('Mentioning or quoting the convention is not a declaration.');
    expect(mapping).toMatch(/is work: respond with/);
  });

  it('has no separate "none of the above" answer', () => {
    expect(mapping).not.toContain('Respond with `0`');
    expect(mapping).not.toContain('any of the above');
  });

  it('every answer it names is one of VALID_ISSUE_TYPES or OPT_OUT_ANSWER, and all four Issue Types are still answers', () => {
    const named = [...mapping.matchAll(/`(\/[a-z_]+|\d+)`/g)].map((match) => match[1]);

    expect(new Set(named)).toEqual(new Set([...VALID_ISSUE_TYPES, OPT_OUT_ANSWER]));
    VALID_ISSUE_TYPES.forEach((type) => {
      expect(mappingLines.some((line) => line.startsWith(`- Respond with \`${type}\``)), `${type} has its own answer bullet`).toBe(true);
    });
  });
});
