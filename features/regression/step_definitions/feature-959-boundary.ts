/**
 * Removes the spawn locks of the issues a row used, under every repository identity a lock may be
 * keyed by.
 */

import * as fs from 'fs';
import type { RepoIdentifier } from '@paysdoc/devplatform';

import { world796 } from '../../regression/step_definitions/feature-796.steps.ts';
import { readLocalRepoIdentity } from '../../../adws/core/localRepoIdentity.ts';
import { getSpawnLockFilePath } from '../../../adws/triggers/spawnGate.ts';
import { s } from './feature-959-world.ts';

/** The lock is keyed by repository: evaluateCandidate by the boundary's, the cron's own release by the cron module's. */
export function spawnLockIdentities(): RepoIdentifier[] {
  const { boundary } = world796();
  const identities = boundary ? [boundary.repoId] : [];
  try {
    return [...identities, readLocalRepoIdentity()];
  } catch {
    return identities;
  }
}

export function removeSpawnLocks(): void {
  for (const identity of spawnLockIdentities()) {
    for (const issueNumber of s.issues) fs.rmSync(getSpawnLockFilePath(identity, issueNumber), { force: true });
  }
}
