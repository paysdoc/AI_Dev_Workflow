import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Platform } from '@paysdoc/devplatform';

vi.mock('../../core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../core')>()),
  log: vi.fn(),
}));

import { log, type LaunchBoundary } from '../../core';
import { DecisionPassKind } from '../decisionPassLock';
import { decisionPassesOnClose, startDecisionPassesOnClose, type DecisionPassRunner } from '../issueClosedDecisionRouter';

const ISSUE = 117;
const AUDIT_PASS_FINISHED = `Issue #${ISSUE} closed: the Regression Suite audit decision pass for acme/target has finished`;

const boundary = { repoId: { owner: 'acme', repo: 'target', platform: Platform.GitHub } } as unknown as LaunchBoundary;

function runners(auditPass: DecisionPassRunner = vi.fn(async () => undefined), promotionPass: DecisionPassRunner = vi.fn(async () => undefined)) {
  return { [DecisionPassKind.RegressionAudit]: auditPass, [DecisionPassKind.Promotion]: promotionPass };
}

function startOnClose(labelNames: readonly string[], passRunners: ReturnType<typeof runners>, onFailure: (error: unknown) => void = vi.fn()) {
  return startDecisionPassesOnClose({ issueNumber: ISSUE, labelNames, boundary, onFailure }, passRunners);
}

function loggedLines(): string[] {
  return vi.mocked(log).mock.calls.map((call) => String(call[0]));
}

beforeEach(() => {
  vi.mocked(log).mockClear();
});

describe('decisionPassesOnClose', () => {
  it('a closed Regression Suite audit calls for the audit decision pass', () => {
    expect(decisionPassesOnClose(['adw:none', 'regression-audit'])).toEqual([DecisionPassKind.RegressionAudit]);
  });

  it('a closed Promotion Proposal calls for the promotion decision pass', () => {
    expect(decisionPassesOnClose(['adw:none', 'promotion-proposal'])).toEqual([DecisionPassKind.Promotion]);
  });

  it('an issue with neither label calls for no pass', () => {
    for (const labelNames of [[], ['adw:feature'], ['adw:none']]) expect(decisionPassesOnClose(labelNames)).toEqual([]);
  });

  it('the labels of the issues the passes file call for no pass', () => {
    expect(decisionPassesOnClose(['adw:chore', 'regression-audit-removal'])).toEqual([]);
    expect(decisionPassesOnClose(['adw:chore', 'regression-promotion'])).toEqual([]);
  });

  it('an issue that carries both labels, even twice, calls for each pass once', () => {
    const labelNames = ['regression-audit', 'promotion-proposal', 'regression-audit', 'promotion-proposal'];

    expect(decisionPassesOnClose(labelNames)).toEqual([DecisionPassKind.Promotion, DecisionPassKind.RegressionAudit]);
  });
});

describe('startDecisionPassesOnClose', () => {
  it("starts the called-for pass with the event's boundary and returns without awaiting it", async () => {
    const auditPass = vi.fn((): Promise<unknown> => new Promise(() => undefined));
    const promotionPass = vi.fn(async () => undefined);

    const started = startOnClose(['regression-audit'], runners(auditPass, promotionPass));

    expect(started).toEqual([DecisionPassKind.RegressionAudit]);
    await vi.waitFor(() => expect(auditPass).toHaveBeenCalledWith(boundary));
    expect(promotionPass).not.toHaveBeenCalled();
    expect(loggedLines()).toContain(`Issue #${ISSUE} closed with the regression-audit label — running the Regression Suite audit decision pass for acme/target`);
    expect(loggedLines()).not.toContain(AUDIT_PASS_FINISHED);
  });

  it('logs that a started pass has finished once it resolves, naming the pass and the repository', async () => {
    startOnClose(['promotion-proposal', 'regression-audit'], runners());

    await vi.waitFor(() => expect(log).toHaveBeenCalledWith(AUDIT_PASS_FINISHED, 'info'));
    await vi.waitFor(() => expect(log).toHaveBeenCalledWith(`Issue #${ISSUE} closed: the Promotion Proposal decision pass for acme/target has finished`, 'info'));
  });

  it('hands a pass that rejects to onFailure and logs no finished line for it', async () => {
    const failure = new Error('forge down');
    const onFailure = vi.fn();

    startOnClose(['regression-audit'], runners(vi.fn(async () => Promise.reject(failure))), onFailure);

    await vi.waitFor(() => expect(onFailure).toHaveBeenCalledWith(failure));
    expect(loggedLines()).not.toContain(AUDIT_PASS_FINISHED);
  });

  it('hands a pass that throws when started to onFailure instead of throwing', async () => {
    const failure = new Error('no providers');
    const onFailure = vi.fn();
    const throwingPass = vi.fn((): Promise<unknown> => {
      throw failure;
    });

    expect(() => startOnClose(['regression-audit'], runners(throwingPass), onFailure)).not.toThrow();

    await vi.waitFor(() => expect(onFailure).toHaveBeenCalledWith(failure));
    expect(loggedLines()).not.toContain(AUDIT_PASS_FINISHED);
  });
});
