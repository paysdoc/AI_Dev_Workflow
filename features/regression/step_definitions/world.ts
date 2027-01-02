import { setWorldConstructor, World, IWorldOptions } from '@cucumber/cucumber';
import type { MockContext, RecordedRequest, FixtureRepoContext } from '../../../test/mocks/types.ts';
import type { ScenarioProofResult } from '../../../adws/phases/scenarioProof.ts';
import type { SubprocessHarness } from '../support/subprocessHarness.ts';

export interface GitInvocation {
  subcommand: string;
  args: string[];
  branch?: string;
}

/** What W-S1 records: how the phase run ended. A `process.exit` the run made is `exitCode`, not `error`. */
export interface PhaseOutcome {
  adwId: string;
  orchestrator: string;
  phase: string;
  resolved: boolean;
  error?: unknown;
  exitCode?: number;
}

export type CleanupEntry = () => void | Promise<void>;

export class RegressionWorld extends World {
  /** Set in the @regression Before hook. */
  mockContext: MockContext | null = null;

  lastExitCode: number = -1;

  /** adwId → temp worktree directory path. */
  worktreePaths: Map<string, string> = new Map();

  /** Lets phase-import When steps resolve a branch to its PR without the gh CLI, which the GitHub API mock cannot serve (no PR-list route). */
  prsByBranch: Map<string, number> = new Map();

  targetBranch: string = '';

  /** Env vars overlaid on process.env for subprocess invocations. */
  harnessEnv: Record<string, string> = {};

  pythonFixture?: FixtureRepoContext;

  scenarioProofResult?: ScenarioProofResult;

  proofDir?: string;

  capturedProofComment?: string;

  phaseOutcome?: PhaseOutcome;

  /** Set in the `@regression and (@subprocess or @webhook)` Before hook; without it W1, W9 and W10 fail. */
  subprocess: SubprocessHarness | null = null;

  /** Standard output and standard error of the last process the subprocess harness ran. */
  lastOutput: string = '';

  /** The issues G4 seeded, which the cron probe claims and the init driver is run for. */
  seededIssues: Set<number> = new Set();

  /** The launch record T-SP4 matched, which T-SP5 reads. */
  matchedLaunch: readonly string[] | null = null;

  /** The number of the issue each `gh issue view` of a harness run asked for, in the order the calls were made. */
  issueReads: readonly number[] = [];

  /** Set by a scenario that plays the Claude CLI itself: returns the script `pointClaudeCodeAtStub` and `harnessEnv` point `CLAUDE_CODE_PATH` at in place of the generic stub. */
  claudeCliStandIn?: () => string;

  /** Run last in, first out by the @regression After hook, each entry guarded, before the mock infrastructure is torn down. */
  cleanup: CleanupEntry[] = [];

  constructor(options: IWorldOptions) {
    super(options);
  }

  getRecordedRequests(): RecordedRequest[] {
    return this.mockContext?.getRecordedRequests() ?? [];
  }
}

setWorldConstructor(RegressionWorld);
