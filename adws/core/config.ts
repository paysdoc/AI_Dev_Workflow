/**
 * Environment-specific concerns (paths, secrets, CLI resolution) live in environment.ts.
 */

export {
  CLAUDE_CODE_PATH,
  resolveClaudeCodePath,
  clearClaudeCodePathCache,
  GITHUB_PAT,
  JIRA_BASE_URL,
  JIRA_EMAIL,
  JIRA_API_TOKEN,
  JIRA_PAT,
  JIRA_PROJECT_KEY,
  GITLAB_TOKEN,
  GITLAB_INSTANCE_URL,
  CLOUDFLARE_ACCOUNT_ID,
  R2_ACCESS_KEY_ID,
  R2_SECRET_ACCESS_KEY,
  COST_API_URL,
  COST_API_TOKEN,
  LOGS_DIR,
  SPECS_DIR,
  AGENTS_STATE_DIR,
  WORKTREES_DIR,
  TARGET_REPOS_DIR,
  REPO_ROOT,
  assertCwdIsRepoRoot,
  getSafeSubprocessEnv,
  buildClaudeLaunchEnv,
} from './environment';

export {
  SLASH_COMMAND_MODEL_MAP,
  SLASH_COMMAND_MODEL_MAP_FAST,
  SLASH_COMMAND_EFFORT_MAP,
  SLASH_COMMAND_EFFORT_MAP_FAST,
  isFastMode,
  getModelForCommand,
  getEffortForCommand,
  type ReasoningEffort,
} from './modelRouting';

export const MAX_TEST_RETRY_ATTEMPTS = parseInt(process.env.MAX_TEST_RETRY_ATTEMPTS || '5', 10);

export const MAX_REVIEW_RETRY_ATTEMPTS = parseInt(process.env.MAX_REVIEW_RETRY_ATTEMPTS || '3', 10);

export const MAX_VALIDATION_RETRY_ATTEMPTS = parseInt(process.env.MAX_VALIDATION_RETRY_ATTEMPTS || '3', 10);

/** Maximum number of upgrade-lane regeneration failures before escalating to a human (default: 3). */
export const MAX_FAILURES = Math.max(1, parseInt(process.env.MAX_FAILURES || '3', 10)) || 3;

export const COST_REPORT_CURRENCIES: readonly string[] = (process.env.COST_REPORT_CURRENCIES || 'EUR')
  .split(',')
  .map(c => c.trim())
  .filter(Boolean);

export const MAX_CONCURRENT_PER_REPO = parseInt(process.env.MAX_CONCURRENT_PER_REPO || '5', 10);

/** Grace period (ms) for cron to avoid racing with webhook processing (default: 5 minutes). */
export const GRACE_PERIOD_MS = 300_000;

export const HEARTBEAT_TICK_INTERVAL_MS = 30_000;

/** Stale-threshold for the hung-orchestrator detector — six missed ticks (default: 180s per PRD). */
export const HEARTBEAT_STALE_THRESHOLD_MS = 180_000;

export const MAX_THINKING_TOKENS = Math.max(0, parseInt(process.env.MAX_THINKING_TOKENS || '63999', 10)) || 63999;

/** Fraction of MAX_THINKING_TOKENS at which to trigger recovery (default: 0.9). */
export const TOKEN_LIMIT_THRESHOLD = parseFloat(process.env.TOKEN_LIMIT_THRESHOLD || '0.9') || 0.9;

export const MAX_CONTEXT_RESETS = Math.max(1, parseInt(process.env.MAX_CONTEXT_RESETS || '3', 10)) || 3;

/** Maximum number of progress checkpoints (novel-state batch boundaries) before the backstop abort (default: 20). */
export const MAX_PROGRESS_CHECKPOINTS = Math.max(1, parseInt(process.env.MAX_PROGRESS_CHECKPOINTS || '20', 10)) || 20;

export const RUNNING_TOKENS = Boolean(process.env.RUNNING_TOKENS);

export const SHOW_COST_IN_COMMENTS = Boolean(process.env.SHOW_COST_IN_COMMENTS);

/** Number of cron poll cycles between pause-queue probe attempts (default: 15 ≈ 5 min at 20s poll). */
export const PROBE_INTERVAL_CYCLES = parseInt(process.env.PROBE_INTERVAL_CYCLES || '15', 10);

/** Max consecutive non-rate-limit probe failures before removing a paused entry (default: 3). */
export const MAX_UNKNOWN_PROBE_FAILURES = parseInt(process.env.MAX_UNKNOWN_PROBE_FAILURES || '3', 10);

/** Number of cron poll cycles between janitor passes (default: 15 ≈ 5 min at 20s poll). */
export const JANITOR_INTERVAL_CYCLES = parseInt(process.env.JANITOR_INTERVAL_CYCLES || '15', 10);

/** Number of cron poll cycles between hung-orchestrator detector passes (default: 5 ≈ 100s at 20s poll). */
export const HUNG_DETECTOR_INTERVAL_CYCLES = parseInt(process.env.HUNG_DETECTOR_INTERVAL_CYCLES || '5', 10);

/** Default 4320 ≈ once per day at 20s POLL_INTERVAL_MS (4320 × 20s = 86 400s). */
export const PER_ISSUE_SCENARIO_SWEEP_INTERVAL_CYCLES = parseInt(process.env.PER_ISSUE_SCENARIO_SWEEP_INTERVAL_CYCLES || '4320', 10);

/** Default 4320 ≈ once per day at 20s POLL_INTERVAL_MS. Generous so the sweep's git/gh actions
 *  (repair commit-and-PR, issue file/refresh/close) do not run every 20s tick. */
export const DOCS_INDEX_SWEEP_INTERVAL_CYCLES = parseInt(process.env.DOCS_INDEX_SWEEP_INTERVAL_CYCLES || '4320', 10);

/** Default 4320 ≈ once per day at 20s POLL_INTERVAL_MS: how often the cron checks whether a repository's Promotion Proposal is due. */
export const PROMOTION_PROPOSAL_INTERVAL_CYCLES = parseInt(process.env.PROMOTION_PROPOSAL_INTERVAL_CYCLES || '4320', 10);

/** Default 4320 ≈ once per day at 20s POLL_INTERVAL_MS, the Per-Issue Sweep's cadence: how often the cron acts on decided or expired Promotion Proposals and decided Regression Suite audits. The cron also acts on them in its first tick after every start. */
export const PROMOTION_DECISION_INTERVAL_CYCLES = parseInt(process.env.PROMOTION_DECISION_INTERVAL_CYCLES || '4320', 10);

/**
 * The least number of days between two Promotion Proposals of a repository (default 7: one a week). Measured from the
 * newest proposal on the forge, so a cron restart does not reset it.
 */
export const PROMOTION_PROPOSAL_INTERVAL_DAYS = Math.max(1, parseInt(process.env.PROMOTION_PROPOSAL_INTERVAL_DAYS || '7', 10)) || 7;

export const AGENT_DEFAULT_TIMEOUT_MS =
  Math.max(1, parseInt(process.env.AGENT_DEFAULT_TIMEOUT_MS || '1800000', 10)) || 1_800_000;
