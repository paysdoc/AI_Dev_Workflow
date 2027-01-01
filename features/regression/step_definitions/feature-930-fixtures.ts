/**
 * Git fixtures: real temporary repositories and a real GitContext, so the scenarios assert on what
 * git recorded rather than on what a mock was called with.
 */

import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { GitContext, createLiteralTokenProvider } from '@paysdoc/devplatform/git';

export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf-8' }).trimEnd();
}

export function writeRepoFile(root: string, relPath: string, contents: string): void {
  const absolute = path.join(root, relPath);
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  fs.writeFileSync(absolute, contents, 'utf-8');
}

export function initRepo(dir: string, branch: string): void {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', branch);
  git(dir, 'config', 'user.email', 'bdd930@adw.local');
  git(dir, 'config', 'user.name', 'BDD 930');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'init');
}

export function newGitContext(owner: string, repo: string, root: string): GitContext {
  return new GitContext({
    owner,
    repo,
    selfHost: false,
    tokenProvider: createLiteralTokenProvider('t'),
    gitIdentity: {
      authorName: 'BDD 930',
      authorEmail: 'bdd930@adw.local',
      committerName: 'BDD 930',
      committerEmail: 'bdd930@adw.local',
    },
    frameworkRepoRoot: root,
    targetReposDir: root,
  });
}
