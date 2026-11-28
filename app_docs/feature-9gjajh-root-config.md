# Root Configuration

## Overview

The root of the ADW repository (`ai-dev-workflow`) is a TypeScript/Bun monorepo that houses the orchestration framework, provider implementations, cost tracking, BDD test suites, and Cloudflare Workers. The `package.json` and `tsconfig.json` at the root govern the main framework codebase; `workers/` subdirectories each have their own `package.json`. The root also holds the living project documentation (`README.md`, `UBIQUITOUS_LANGUAGE.md`) and ADW's own `.adw/` metadata, which describe the pipeline as it runs today.

## Responsibilities

- Declare the project as an ESM module (`"type": "module"`) with name `ai-dev-workflow`.
- Expose the primary development scripts: `build` (tsc), `lint` (eslint), `test` (tsc --noEmit type-check), `test:unit` (vitest run), `test:unit:watch` (vitest watch), `test:docker` / `test:docker:build` (BDD suite in Docker isolation), and JSONL schema tools (`jsonl:probe`, `jsonl:probe:check`, `jsonl:check`, `jsonl:update`).
- Declare runtime dependencies: `@aws-sdk/client-s3` (R2 uploads), `@cucumber/gherkin` and `@cucumber/messages` (promotion system Gherkin parser), `ajv` (JSON schema validation), `dotenv` (env loading), `fast-xml-parser` (JUnit XML parsing for test results).
- Declare dev dependencies: `@cucumber/cucumber` (BDD runner), TypeScript toolchain (`typescript`, `tsx`, `ts-node`), ESLint with TypeScript plugin, and `vitest`.
- The `workers/` directory contains two independent Cloudflare Workers (`cost-api/` and `screenshot-router/`), each with its own `package.json`, `wrangler.toml`, and build/deploy lifecycle.
- The `adws/` directory is the main framework source: orchestrators (`adwSdlc.tsx`, `adwChore.tsx`, etc.), phases, providers, cost, promotion, r2, jsonl, and types modules.
- The `features/` directory holds regression and per-issue BDD scenarios.
- The `specs/` directory holds per-run implementation plans; the `docs/` directory holds the ADRs (`docs/adr/`) and PRDs (`docs/prd/`).
- The `app_docs/` directory holds living module reference documents (this file among them).
- `.github/` holds repo-level automation config: CI workflows (`workflows/`), the ADW policy file (`adw.yml`), and the Dependabot config (`dependabot.yml`).
- `README.md` describes the pipeline as it currently runs: per-issue scenarios are written in parallel with the plan, one per acceptance criterion observable at a declared Real Boundary and none (with the reason stated) when the issue has none; `alignmentAgent` reconciles plan and scenarios in a single pass; the build agent writes the step definitions; a boundary-tag gate checks `@boundary-<name>` tags; the Regression Suite grows only through a human-decided Promotion (ADR-0068). Removed mechanisms (the scoring promotion sweep, the step-definition agent) appear only as history.
- `UBIQUITOUS_LANGUAGE.md` is the domain glossary. **Step Definition** is written by the Build Agent in TDD Mode (no separate step-definition Agent; an undefined step fails the scenario test phase). **Plan Validation** stays defined so older documents remain readable, but no Orchestrator runs it; **Alignment** is the reconciliation in use.
- `.adw/scenarios.md` declares ADW's own Real Boundaries under `## Real Boundaries` (one entry, `subprocess`), read by `scenario_writer`, the reviewer and the scenario test phase's boundary-tag gate.

## Contracts & Invariants

- `README.md`, `adws/README.md` and `UBIQUITOUS_LANGUAGE.md` never describe as current behaviour the scoring promotion sweep, the `@promotion-suggested` tag, the step-definition agent or phase, a unit test paired with each scenario, a vocabulary gate on Per-Issue Scenarios, or Plan Validation as a phase that runs.
- Per-Issue Scenarios are phrased freely; only the Regression Suite uses the Vocabulary Registry named in `.adw/scenarios.md`.
- `.adw/conditional_docs.md` must pass the docs-index lint (`bun run lint:docs-index`, `adws/checkLivingDocsIndex.ts`) after any edit.

## Configuration

TypeScript configuration is in `tsconfig.json` at the root. ESLint configuration is in `eslint.config.js`. Bun is the primary runtime (`bunx tsx` for scripts). Vitest for unit tests. Docker for isolated BDD test runs (`test/Dockerfile`, `test/docker-run.sh`).

- `.github/adw.yml`: opt-in/opt-out ADW policy switches (e.g. `unitTests`, `hitl`). Lives outside `.adw/` so `/adw_init` regeneration never overwrites it.
- `.github/dependabot.yml`: version-update config, restricted (via `allow: dependency-name`) to `@paysdoc/devplatform`, the published npm package providing ADW's git core and forge adapters. Runs weekly against `dev`, labels PRs `dependencies`, and uses `package-ecosystem: "bun"` (resolves from npm but also regenerates the repo's `bun.lock`, since there is no `package-lock.json`). Bump PRs are merged by hand — they carry no backing issue, so they sit outside the issue-keyed ADW pipeline; see `adws/README.md` ("Dependabot bump PRs (outside the pipeline)") for how ADW's triggers ignore them and the rules against labelling them `adw:*` or posting ADW directive comments on them.
- `.github/workflows/`: CI workflows, including `git-cli-guard.yml` (guards direct git/gh CLI usage), `regression.yml`, and `envelope-conformance.yml` (installs a **pinned** Claude CLI version — the pin and its bump policy live in that workflow's `CLAUDE_CLI_VERSION` env block — asserts `claude --version` matches, runs `bun run jsonl:check`, then `bun run jsonl:probe:check`, which authenticates with the `ANTHROPIC_API_KEY` secret and fails the run with an error naming the secret when it is missing).

## Gotchas

- The `test` script runs `tsc --noEmit` (type-check only), not the unit test suite; use `test:unit` for vitest tests.
- `fast-xml-parser` is pinned at `^5.9.0` as a runtime dependency; the JUnit entity-expansion fix requires a version-independent pin on the `entityExpansion` option (see memory note on issue #623).
- Workers are not part of the root build; each worker must be built and deployed independently from its own subdirectory.
- `.adw/coding_guidelines.md`'s **Testing** bullet still calls BDD scenarios ADW's independent validation and says unit tests never stand in for scenario proof — the ADR-0018 framing that ADR-0067 supersedes in part (for in-process behaviour, unit tests are the only proof). ADR-0067's `## Divergence` records it as a bug awaiting a follow-up; do not treat that bullet as current policy.
- `.adw/scenarios.md`'s `## Regression Scenario Directory` names the regression suite's directory; `scenario_writer` never writes into it.
- The `@cucumber/cucumber` dev dependency is the BDD runner for `features/regression/`; per-issue feature files under `features/per-issue/` are also run through this runner during scenario proof.

## Decisions

- [ADR-0005](../docs/adr/0005-adw-directory-config-per-target-repo.md) — Each target repository describes itself in a `.adw/` directory of Markdown files
- [ADR-0009](../docs/adr/0009-bun-as-package-manager-node-as-runtime.md) — Bun is the package manager and launcher; Node is the runtime
- [ADR-0018](../docs/adr/0018-unit-tests-restored-alongside-bdd.md) — Unit tests restored alongside BDD scenarios
- [ADR-0019](../docs/adr/0019-dev-and-main-branches-with-runner-clone.md) — Pipeline work lands on `dev`; the runner executes a separate clone of `main`
- [ADR-0021](../docs/adr/0021-behavioural-test-harness-with-mocked-boundaries.md) — Behavioural test harness with mocked external boundaries
- [ADR-0022](../docs/adr/0022-review-proof-in-r2-behind-router-worker.md) — Proof images stored in R2 and served by a router Worker
- [ADR-0030](../docs/adr/0030-cloudflare-dns-managed-by-hand.md) — Cloudflare DNS records managed by hand
- [ADR-0037](../docs/adr/0037-tiered-regression-suite-with-fixed-vocabulary.md) — Tiered regression suite with a fixed vocabulary
- [ADR-0051](../docs/adr/0051-forge-agnostic-core-and-devplatform-dependency.md) — ADW depends on `@paysdoc/devplatform` and contains no forge-specific code
- [ADR-0054](../docs/adr/0054-comment-discipline.md) — Comments say only what the code cannot
- [ADR-0057](../docs/adr/0057-subscription-by-default-api-key-by-choice.md) — The pipeline runs on the Claude subscription by default; an operator may choose API billing by setting the key
- [ADR-0067](../docs/adr/0067-scenarios-prove-only-behaviour-at-a-declared-real-boundary.md) — Scenarios prove only behaviour at a declared real boundary, one per acceptance criterion; unit tests are not paired with them
