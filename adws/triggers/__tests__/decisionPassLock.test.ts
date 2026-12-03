import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Platform, type RepoIdentifier } from '@paysdoc/devplatform';

vi.mock('../../core/processLiveness', () => ({
  getProcessStartTime: vi.fn(),
  isProcessLive: vi.fn(),
}));

vi.mock('../../core', () => ({
  log: vi.fn(),
}));

import { DecisionPassKind, acquireDecisionPassLock, decisionPassLockPath, releaseDecisionPassLock } from '../decisionPassLock';
import { getProcessStartTime, isProcessLive } from '../../core/processLiveness';
import { log } from '../../core';

const START_TIME = 'fake-start-time-123';
const WIDGETS: RepoIdentifier = { owner: 'acme', repo: 'widgets', platform: Platform.GitHub };
const GADGETS: RepoIdentifier = { owner: 'acme', repo: 'gadgets', platform: Platform.GitHub };
const ONE_ATTEMPT = { attempts: 1, retryMs: 0 };

const mockIsProcessLive = vi.mocked(isProcessLive);

let stateDir = '';

function lockPath(repoId: RepoIdentifier = WIDGETS, kind: DecisionPassKind = DecisionPassKind.RegressionAudit): string {
  return decisionPassLockPath(repoId, kind, stateDir);
}

function take(ownPid: number, repoId: RepoIdentifier = WIDGETS, kind: DecisionPassKind = DecisionPassKind.RegressionAudit): Promise<boolean> {
  return acquireDecisionPassLock(repoId, kind, { stateDir, ownPid, wait: ONE_ATTEMPT });
}

function holderPid(repoId: RepoIdentifier = WIDGETS, kind: DecisionPassKind = DecisionPassKind.RegressionAudit): number {
  return (JSON.parse(fs.readFileSync(lockPath(repoId, kind), 'utf-8')) as { pid: number }).pid;
}

function writeLockFile(content: string): void {
  fs.mkdirSync(path.dirname(lockPath()), { recursive: true });
  fs.writeFileSync(lockPath(), content, 'utf-8');
}

beforeEach(() => {
  stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'decision-pass-lock-test-'));
  vi.clearAllMocks();
  vi.mocked(getProcessStartTime).mockReturnValue(START_TIME);
  mockIsProcessLive.mockReturnValue(false);
});

afterEach(() => {
  fs.rmSync(stateDir, { recursive: true, force: true });
});

describe('acquireDecisionPassLock', () => {
  it("takes a free lock and records the holder's pid, start time, repository and pass at the pass's path for the repository", async () => {
    expect(await take(4242)).toBe(true);

    expect(lockPath()).toBe(path.join(stateDir, 'decision_pass_locks', 'acme_widgets_regression-audit-decision.json'));
    const record = JSON.parse(fs.readFileSync(lockPath(), 'utf-8'));
    expect(record).toMatchObject({ pid: 4242, pidStartedAt: START_TIME, repoKey: 'acme/widgets', kind: 'regression-audit-decision' });
    expect(typeof record.startedAt).toBe('string');
    expect(getProcessStartTime).toHaveBeenCalledWith(4242);
  });

  it('refuses a lock whose holder is live, also when the holder is this very process', async () => {
    mockIsProcessLive.mockReturnValue(true);
    expect(await take(1111)).toBe(true);

    expect(await take(2222)).toBe(false);
    expect(await take(1111)).toBe(false);
    expect(holderPid()).toBe(1111);
    expect(mockIsProcessLive).toHaveBeenCalledWith(1111, START_TIME);
  });

  it('takes over a lock whose holder is dead', async () => {
    writeLockFile(JSON.stringify({ pid: 9999, pidStartedAt: 'old-start-time', repoKey: 'acme/widgets', kind: 'regression-audit-decision', startedAt: new Date().toISOString() }));

    expect(await take(3333)).toBe(true);

    expect(mockIsProcessLive).toHaveBeenCalledWith(9999, 'old-start-time');
    expect(holderPid()).toBe(3333);
  });

  it('takes over a lock file that cannot be read as a record', async () => {
    mockIsProcessLive.mockReturnValue(true);
    for (const content of ['not-valid-json', 'null', '{"pid":"7"}']) {
      writeLockFile(content);
      expect(await take(5555)).toBe(true);
      expect(holderPid()).toBe(5555);
      fs.rmSync(lockPath());
    }
  });

  it('keeps the locks of other repositories and of the other pass apart', async () => {
    mockIsProcessLive.mockReturnValue(true);

    expect(await take(1001, WIDGETS, DecisionPassKind.RegressionAudit)).toBe(true);
    expect(await take(1002, GADGETS, DecisionPassKind.RegressionAudit)).toBe(true);
    expect(await take(1003, WIDGETS, DecisionPassKind.Promotion)).toBe(true);

    expect(holderPid(WIDGETS, DecisionPassKind.RegressionAudit)).toBe(1001);
    expect(holderPid(GADGETS, DecisionPassKind.RegressionAudit)).toBe(1002);
    expect(holderPid(WIDGETS, DecisionPassKind.Promotion)).toBe(1003);
  });

  it('waits for a held lock and takes it once the holder releases it', async () => {
    mockIsProcessLive.mockReturnValue(true);
    expect(await take(7001)).toBe(true);
    const sleep = vi.fn(async (_ms: number): Promise<void> => {
      if (sleep.mock.calls.length === 2) releaseDecisionPassLock(WIDGETS, DecisionPassKind.RegressionAudit, { stateDir });
    });

    const taken = await acquireDecisionPassLock(WIDGETS, DecisionPassKind.RegressionAudit, { stateDir, ownPid: 7002, wait: { attempts: 5, retryMs: 10, sleep } });

    expect(taken).toBe(true);
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(10);
    expect(holderPid()).toBe(7002);
  });

  it("gives up after the wait's attempts and leaves the holder's lock in place", async () => {
    mockIsProcessLive.mockReturnValue(true);
    expect(await take(7001)).toBe(true);
    const held = fs.readFileSync(lockPath(), 'utf-8');
    vi.mocked(log).mockClear();
    const sleep = vi.fn(async (_ms: number): Promise<void> => undefined);

    const taken = await acquireDecisionPassLock(WIDGETS, DecisionPassKind.RegressionAudit, { stateDir, ownPid: 7002, wait: { attempts: 3, retryMs: 10, sleep } });

    expect(taken).toBe(false);
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(fs.readFileSync(lockPath(), 'utf-8')).toBe(held);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('pid 7001'), 'info');
  });

  it('never throws when the state directory cannot be written, answering false and logging the error', async () => {
    const regularFile = path.join(stateDir, 'not-a-directory');
    fs.writeFileSync(regularFile, '', 'utf-8');

    const taken = await acquireDecisionPassLock(WIDGETS, DecisionPassKind.RegressionAudit, { stateDir: regularFile, ownPid: 1, wait: ONE_ATTEMPT });

    expect(taken).toBe(false);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('acme/widgets'), 'error');
  });
});

describe('releaseDecisionPassLock', () => {
  it('release removes the lock, and releasing a lock that is gone does not throw', async () => {
    mockIsProcessLive.mockReturnValue(true);
    expect(await take(8001)).toBe(true);

    releaseDecisionPassLock(WIDGETS, DecisionPassKind.RegressionAudit, { stateDir });

    expect(fs.existsSync(lockPath())).toBe(false);
    expect(() => releaseDecisionPassLock(WIDGETS, DecisionPassKind.RegressionAudit, { stateDir })).not.toThrow();
    expect(await take(8002)).toBe(true);
  });
});
