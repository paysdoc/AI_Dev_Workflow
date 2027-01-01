/**
 * The processes that stand in for orchestrators. A dead orchestrator is a short-lived child whose
 * pid and start token were captured while it lived; a live one is a throwaway long-lived child.
 * A made-up pid is never written anywhere: liveness is decided against a real process table entry.
 */

import { type ChildProcess } from 'child_process';

export interface OrchestratorProcess {
  readonly child: ChildProcess;
  readonly pid: number;
  /** The platform start token captured while the process lived (`getProcessStartTime`). */
  readonly startToken: string;
}

function hasExited(owner: OrchestratorProcess): boolean {
  return owner.child.exitCode !== null || owner.child.signalCode !== null;
}

export async function killOrchestratorProcess(owner: OrchestratorProcess): Promise<void> {
  if (hasExited(owner)) return;
  await new Promise<void>((resolve) => {
    owner.child.once('exit', () => resolve());
    owner.child.kill('SIGKILL');
  });
}
