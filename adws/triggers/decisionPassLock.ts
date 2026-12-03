/**
 * The webhook runs a decision pass as soon as the owner closes a Regression Suite audit or a Promotion Proposal, and the cron runs
 * the same pass on its cadence, in another process. Two runs that both list a decided issue before either has recorded its
 * decision would both miss the lookup of the issue the other is filing, and both file. One run per repository and per pass at a
 * time closes that gap: a run that waited lists the issues only once the run before it has recorded its decisions.
 *
 * It follows the spawn lock's idiom (`spawnGate.ts`): an exclusive create of a record naming the holder's pid and start time,
 * refused while that process is live, taken over once it is dead.
 */

import * as fs from 'fs';
import * as path from 'path';
import type { RepoIdentifier } from '@paysdoc/devplatform';
import { log } from '../core';
import { AGENTS_STATE_DIR } from '../core/config';
import { getProcessStartTime, isProcessLive } from '../core/processLiveness';
import type { LockWait } from '../phases/orchestratorLock';

export enum DecisionPassKind {
  Promotion = 'promotion-decision',
  RegressionAudit = 'regression-audit-decision',
}

/** Longer than a promotion pass takes to land its decline pull request, so a waiting run acts right after the run it waited for. */
export const DECISION_PASS_LOCK_WAIT: LockWait = { attempts: 60, retryMs: 2_000 };

export interface DecisionPassLockOptions {
  readonly wait?: LockWait;
  readonly stateDir?: string;
  readonly ownPid?: number;
}

type RepoKey = Pick<RepoIdentifier, 'owner' | 'repo'>;

interface DecisionPassLockRecord {
  readonly pid: number;
  readonly pidStartedAt: string;
  readonly repoKey: string;
  readonly kind: DecisionPassKind;
  readonly startedAt: string;
}

interface Attempt {
  readonly taken: boolean;
  /** The live process that holds the lock, when this run could not take it. */
  readonly holderPid?: number;
}

const LABEL = 'decisionPassLock';
const LOCK_DIR = 'decision_pass_locks';

const sleepFor = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export function decisionPassLockPath(repoId: RepoKey, kind: DecisionPassKind, stateDir: string = AGENTS_STATE_DIR): string {
  return path.join(stateDir, LOCK_DIR, `${repoId.owner}_${repoId.repo}_${kind}.json`);
}

function repoKeyOf(repoId: RepoKey): string {
  return `${repoId.owner}/${repoId.repo}`;
}

function isLockRecord(value: unknown): value is DecisionPassLockRecord {
  if (typeof value !== 'object' || value === null) return false;
  const { pid, pidStartedAt } = value as Record<string, unknown>;
  return typeof pid === 'number' && typeof pidStartedAt === 'string';
}

function readLockRecord(filePath: string): DecisionPassLockRecord | null {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    return isLockRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function removeLockFile(filePath: string): void {
  try {
    fs.unlinkSync(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

function tryExclusiveCreate(filePath: string, record: DecisionPassLockRecord): boolean {
  try {
    fs.writeFileSync(filePath, JSON.stringify(record, null, 2), { flag: 'wx' });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw error;
  }
}

function isLiveHolder(holder: DecisionPassLockRecord | null): holder is DecisionPassLockRecord {
  return holder !== null && holder.pidStartedAt !== '' && isProcessLive(holder.pid, holder.pidStartedAt);
}

/** A record that cannot be read is taken over as one whose holder is dead. */
function takeOver(filePath: string, record: DecisionPassLockRecord, stale: DecisionPassLockRecord | null): Attempt {
  if (stale !== null) log(`${LABEL}: taking over the ${record.kind} lock of ${record.repoKey} from pid ${stale.pid}, which is dead`);
  removeLockFile(filePath);
  return { taken: tryExclusiveCreate(filePath, record) };
}

/** The holder's own process counts as live too, so a second run in the same process waits like one in another process. */
function attemptOnce(filePath: string, record: DecisionPassLockRecord): Attempt {
  if (tryExclusiveCreate(filePath, record)) return { taken: true };
  const holder = readLockRecord(filePath);
  if (isLiveHolder(holder)) return { taken: false, holderPid: holder.pid };
  return takeOver(filePath, record, holder);
}

async function waitForLock(filePath: string, record: DecisionPassLockRecord, wait: LockWait): Promise<boolean> {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  for (let attempt = 1; attempt <= wait.attempts; attempt++) {
    if (attempt > 1) await (wait.sleep ?? sleepFor)(wait.retryMs);
    const { taken, holderPid } = attemptOnce(filePath, record);
    if (taken) return true;
    if (attempt === 1) log(`${LABEL}: the ${record.kind} lock of ${record.repoKey} is held by pid ${holderPid ?? 'unknown'} — waiting for it`, 'info');
  }
  return false;
}

/** True once this run holds the lock; false after the wait's last refused attempt, or on any error. Never throws. */
export async function acquireDecisionPassLock(repoId: RepoKey, kind: DecisionPassKind, options: DecisionPassLockOptions = {}): Promise<boolean> {
  const { wait = DECISION_PASS_LOCK_WAIT, stateDir = AGENTS_STATE_DIR, ownPid = process.pid } = options;
  const repoKey = repoKeyOf(repoId);
  try {
    const record: DecisionPassLockRecord = { pid: ownPid, pidStartedAt: getProcessStartTime(ownPid) ?? '', repoKey, kind, startedAt: new Date().toISOString() };
    return await waitForLock(decisionPassLockPath(repoId, kind, stateDir), record, wait);
  } catch (error) {
    log(`${LABEL}: could not take the ${kind} lock of ${repoKey}: ${error}`, 'error');
    return false;
  }
}

/** Never throws. */
export function releaseDecisionPassLock(repoId: RepoKey, kind: DecisionPassKind, options: Pick<DecisionPassLockOptions, 'stateDir'> = {}): void {
  try {
    removeLockFile(decisionPassLockPath(repoId, kind, options.stateDir));
  } catch (error) {
    log(`${LABEL}: could not release the ${kind} lock of ${repoKeyOf(repoId)}: ${error}`, 'warn');
  }
}
