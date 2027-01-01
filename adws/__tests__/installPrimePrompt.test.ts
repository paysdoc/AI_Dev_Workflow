import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'url';
import * as fs from 'fs';
import * as path from 'path';

/**
 * `install.md` and `prime.md` are copied into every target repository, so what they tell the agent reaches all of them. These
 * tests pin that `/install` writes no tracked file and that `/prime` reads only the file list, the README and the ADR index: a
 * line that creeps back would surface only as an install agent that rewrites the README on every run.
 */
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '../..');
const INSTALL = '.claude/commands/install.md';
const PRIME = '.claude/commands/prime.md';

function linesOf(relativePath: string): string[] {
  return fs.readFileSync(path.join(REPO_ROOT, relativePath), 'utf-8').split('\n');
}

/** From the first line equal to the heading up to the next line that starts a `## ` section, or the end of the lines. */
function section(lines: readonly string[], heading: string): string[] {
  const start = lines.indexOf(heading);
  expect(start, `has a "${heading}" section`).toBeGreaterThanOrEqual(0);
  const end = lines.findIndex((line, index) => index > start && line.startsWith('## '));
  return lines.slice(start, end === -1 ? undefined : end);
}

/** The non-blank lines of a section, without its heading. */
function bodyOf(lines: readonly string[], heading: string): string[] {
  return section(lines, heading).slice(1).filter((line) => line.trim() !== '');
}

describe('install.md writes no tracked file', () => {
  it.each(['ubiquitous-language', 'Update README.md', 'Project Structure', 'Compare README.md'])('does not mention %s', (phrase) => {
    expect(linesOf(INSTALL).join('\n')).not.toContain(phrase);
  });

  it('reads .env.sample and never .env', () => {
    expect(section(linesOf(INSTALL), '## Read')).toEqual(['## Read', '.env.sample (never read .env)', '']);
  });

  it('has one ## Read and Execute section, which names prime.md', () => {
    const lines = linesOf(INSTALL);

    expect(lines.filter((line) => line === '## Read and Execute')).toHaveLength(1);
    expect(bodyOf(lines, '## Read and Execute')).toEqual(['.claude/commands/prime.md']);
  });

  it('has the one bullet that installs dependencies under ## Run', () => {
    expect(bodyOf(linesOf(INSTALL), '## Run')).toEqual(['- Install dependencies']);
  });
});

describe('prime.md reads the file list, the README and the ADR index, and nothing else', () => {
  it('runs git ls-files', () => {
    expect(bodyOf(linesOf(PRIME), '## Run')).toEqual(['git ls-files']);
  });

  it('reads the README and, when it exists, the ADR index', () => {
    expect(bodyOf(linesOf(PRIME), '## Read')).toEqual(['README.md', 'docs/adr/README.md (when that file exists)']);
  });

  it.each(['adws/README.md', 'conditional_docs'])('does not name %s', (phrase) => {
    expect(linesOf(PRIME).join('\n')).not.toContain(phrase);
  });
});
