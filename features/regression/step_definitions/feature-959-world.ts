import * as fs from 'fs';
import * as path from 'path';

import { AGENTS_STATE_DIR, LOGS_DIR } from '../../../adws/core/config.ts';
import type { OrchestratorProcess } from './feature-959-processes.ts';

/** Only feature-959 carries this tag; the flagged feature-908 and feature-912 rows run under their own harness. */
export const OWN_ROWS = '@dead-orchestrator-takeover';

export const s: {
  usedAdwIds: Set<string>;
  tempDirs: string[];
  /** adwIds whose orchestrator log this scenario seeded before the launch. */
  seededLogs: Set<string>;
  nonExecutableCli: string;
  launchStartedAt: number;
  processes: OrchestratorProcess[];
  issues: Set<number>;
  savedQueueRaw: string | null;
  savedAuthGate: string | null;
  /** The PR review a row runs in this process, and the release that ends its lifecycle. */
  prReview: Promise<boolean> | null;
  releasePrReview: (() => void) | null;
} = {
  usedAdwIds: new Set(),
  tempDirs: [],
  seededLogs: new Set(),
  nonExecutableCli: '',
  launchStartedAt: 0,
  processes: [],
  issues: new Set(),
  savedQueueRaw: null,
  savedAuthGate: null,
  prReview: null,
  releasePrReview: null,
};

export function resetState(): void {
  s.usedAdwIds = new Set();
  s.tempDirs = [];
  s.seededLogs = new Set();
  s.nonExecutableCli = '';
  s.launchStartedAt = 0;
  s.processes = [];
  s.issues = new Set();
  s.savedQueueRaw = null;
  s.savedAuthGate = null;
  s.prReview = null;
  s.releasePrReview = null;
}

export function removeAdwIdArtefacts(adwId: string): void {
  fs.rmSync(path.join(AGENTS_STATE_DIR, adwId), { recursive: true, force: true });
  fs.rmSync(path.join(LOGS_DIR, adwId), { recursive: true, force: true });
}

export function removeScenarioArtefacts(): void {
  for (const adwId of s.usedAdwIds) removeAdwIdArtefacts(adwId);
  for (const dir of s.tempDirs) fs.rmSync(dir, { recursive: true, force: true });
}
