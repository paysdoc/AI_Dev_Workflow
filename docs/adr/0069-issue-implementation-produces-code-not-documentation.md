---
status: accepted
date: 2027-01-01
recorded: 2027-01-01
provenance:
  - kind: transcript
    source: "Claude Code session c74bf765, grill of 2027-01-01"
supersedes: ["0005", "0027", "0044", "0053"]
superseded-by: []
---

# Implementing an issue produces code, not documentation: living docs removed, the README trimmed and updated by the builder

## Context and Problem Statement

The owner's statement that opened the session: implementing an issue "produces too much documentation"; it should be "code only", with two exceptions, ADRs and "incidental documentation that is essential for understanding the code", and a README that is still updated "but kept as concise as possible".

The pipeline wrote documentation in two places on every run:

* The document phase ran `/document`, which rewrote a module doc in `app_docs/` and its entry in `.adw/conditional_docs.md` ([ADR-0044](0044-living-docs-per-module.md)). Keeping that index honest took a CI gate, a daily sweep and a convergence pass ([ADR-0053](0053-docs-index-health-gate-and-sweep.md)).
* `/install`, which runs at the start of every workflow, rewrote the README's feature list, re-synced its `Project Structure` file tree and executed the `ubiquitous-language` skill.

Measured on 2027-01-01: `app_docs/` held 48 docs (696 KB) and had churned +2,927/−2,847 lines in 120 days; the index was 1,216 lines; `README.md` was 1,455 lines, 1,058 of them the file tree; `adws/README.md` was 934 lines with its scenario sections repeated three times.

The decision covers `/document`, the document phase, `app_docs/`, `.adw/conditional_docs.md` and the code that guards it, `/install`, `/prime`, the planning prompts, the build prompts, `review.md`, and both READMEs. It applies to this repository and to every target repository.

## Decision Drivers

* The owner wants the output of an issue to be code.
* A prose paraphrase of the code has to be kept true by machinery, and that machinery is itself code to maintain.
* A step that edits tracked files on every run produces churn whether or not the issue changed anything worth describing.
* One pipeline behaviour for all repositories; no per-repository switch.

## Considered Options

For the living docs: delete them outright; keep thinner module docs.

For what planners read in their place: nothing, they search the code; a replacement index.

For the module-to-ADR mapping (`Decisions:` blocks): drop it and have planners read the ADR index; keep a mapping file.

For who updates the README: the builder, in the same change, only when the change alters something the README states; a dedicated README phase; `/install`, as before.

For README length: a prompt rule; a CI line-count gate.

For what "incidental documentation" may be: in-code comments only; standalone Markdown where the builder judges it essential.

For ADRs: written only in interactive sessions; written by pipeline agents.

For stale `app_docs/` and `.adw/conditional_docs.md` in target repositories: left for the owner to delete by hand; an automated cleanup.

## Decision Outcome

Chosen: delete the living docs; no replacement index; drop the mapping; the builder updates the README; a prompt rule for length; comments only; ADRs stay interactive; no automated cleanup in targets.

* **The living docs are removed.** `app_docs/`, `/document`, the document phase and `.adw/conditional_docs.md` go, in this repository and as pipeline behaviour everywhere. Thinner docs were rejected because they keep the gate, the sweep and the convergence logic.
* **The machinery goes with them.** `docsIndexHealth`, `docsDecisions`, `docsGuards`, `docsSelfCheck`, `conditionalDocsRegistry`, `checkLivingDocsIndex`, `docsIndexSweep` and its defaults, `docsIndexReportBody`, the `lint:docs-index` CI job, the sweep tick in the cron, `adwDocument.tsx`, `adwPlanBuildDocument.tsx`, the document phase in `adwSdlc.tsx` and `adwChore.tsx`, the `adw_init` step that generates `conditional_docs.md`, and their unit tests and scenarios.
* **Planners get no index.** They find relevant code by searching it. The planning prompts lose their conditional-docs lines.
* **The module-to-ADR mapping is dropped.** `/prime` reads `docs/adr/README.md` when it exists, and a planner opens the records whose titles match the task.
* **`/install` writes nothing.** It installs dependencies and runs `/prime`. Every README instruction and the `ubiquitous-language` execution are removed from it. `UBIQUITOUS_LANGUAGE.md` changes only in interactive sessions.
* **`/prime` reads three things:** `git ls-files`, `README.md`, and `docs/adr/README.md` when present. It no longer reads `adws/README.md`, an ADW-only file named in a command shipped to every target, nor the conditional-docs guide.
* **The builder owns the README.** `/implement` and `implement-tdd` carry the rule: update a README in the same change only when the change alters something that README already states (setup, commands, configuration, user-visible behaviour); edit in place; never add a section for a single change. The line "Keep the README and setup instructions current" leaves `.adw/coding_guidelines.md`, because that file is a per-repository copy and a rule there never reaches existing targets. `adws/README.md` is held to the same rule.
* **The `Project Structure` file tree is deleted** from the README and nothing regenerates it.
* **No length gate.** The bloat came from instructions that demanded it (the tree, "10–20 bullets"), so removing those instructions is the fix; a line count would fail builds over an arbitrary number.
* **A one-off trim** of both READMEs is done by hand with the owner, so the in-place rule does not preserve a bloated baseline.
* **Incidental documentation means comments.** A build never creates a standalone `.md`. What a comment may say is already fixed by [ADR-0054](0054-comment-discipline.md).
* **The reviewer enforces it.** `review.md` raises a blocker when a build adds a standalone `.md` outside `README.md` files and `docs/adr/`.
* **ADRs stay interactive.** No pipeline agent writes to `docs/adr/`. The exception the owner named means the pipeline leaves the records alone, not that it starts writing them.
* **Out of scope, untouched:** `features/regression/vocabulary.md` (a registry the scenario tooling reads; see [ADR-0067](0067-scenarios-prove-only-behaviour-at-a-declared-real-boundary.md) and [ADR-0068](0068-promotion-by-nomination-and-human-decided-proposal.md)), `docs/prd/`, `UBIQUITOUS_LANGUAGE.md` and `known_issues.md`.
* **Delivery.** No PRD. Three issues: the prompt changes first; the deletion second, blocked by the first so that planners never read an index that is gone; the README trim third, interactive. The deletion is released to the runner and the runner restarted on the day it merges, because the runner executes the release branch ([ADR-0019](0019-dev-and-main-branches-with-runner-clone.md)) and its daily sweep would otherwise run against a default branch with no index.

Eventualities deliberately left unhandled:

* Existing `app_docs/` and `.adw/conditional_docs.md` in target repositories stay until the owner deletes them. Nothing reads them once `/prime` and the planners stop pointing there.
* Screenshots the document phase copied into `app_docs/assets/` are no longer kept in the repository.
* A run already in flight that reaches a removed document phase fails or skips once.
* Links into `app_docs/` from old issues and pull requests go dead.

### Consequences

* Good, because an issue's diff is code, tests and, rarely, a README line.
* Good, because about ten modules, a CI job, a cron sweep and two orchestrators are deleted, with their tests.
* Good, because every run stops paying for a document agent and for an install agent that rewrites the README.
* Good, because priming cost no longer depends on an index that can regress.
* Bad, because a planner has no summary of a module's contracts and gotchas and must read the code; what the module docs recorded beyond the code is lost unless it is a comment or an ADR.
* Bad, because nothing maps a module to the records that govern it; a planner that does not recognise a relevant title in the ADR index will miss the record.
* Bad, because README conciseness rests on a prompt rule, and the reviewer's `.md` blocker is an agent's judgement, not a deterministic check.
* Bad, because `document.md` and `adw_init.md` are `hashInputs`, so the change raises `.adw-version` and runs an upgrade on every registered target ([ADR-0042](0042-hash-versioned-self-upgrade.md)).
* Bad, because stale docs remain in target repositories until removed by hand.

### Confirmation

No gate enforces this decision. The checks are: `app_docs/` and `.adw/conditional_docs.md` absent from `git ls-files`; `grep -rn "conditional_docs\|app_docs" .claude adws` returning nothing outside history notes; and `install.md` containing no instruction that writes a file.

Checked against the code on 2027-01-01, before any change:

* `.claude/commands/install.md` executes `prime.md` and `.claude/skills/ubiquitous-language/SKILL.md`, then carries three `Update README.md` instructions, one requiring "typically 10–20 bullets" and one re-syncing the `Project Structure` section against `git ls-files`.
* `adws/phases/installPhase.ts` runs the install agent and stores its output as `config.installContext`, which `planPhase.ts` and `scenarioPhase.ts` pass to their agents.
* `.claude/commands/prime.md` reads `README.md`, `adws/README.md` and `.claude/commands/conditional_docs.md`.
* `grep -rln "docs/adr" .claude adws` finds writers only in the `write-an-adr` and `domain-modeling` skills; `document.md` and the docs-index modules read the records.
* `.adw/conditional_docs.md` has 47 `Decisions:` blocks; `docs/adr/` held 68 records.
* `adw_init.md` lists `.claude/commands/document.md` under `hashInputs`.
* Eighteen files under `features/`, `adws/__tests__/` and `test/` reference the living docs.

## Divergence

The prompt changes and the deletion are built. The one-off trim of `README.md` and `adws/README.md`, done by hand with the owner (the third issue under Delivery), is still open, so both READMEs are longer than this decision intends. The section is deleted when that issue closes.

## More Information

* Supersedes [ADR-0044](0044-living-docs-per-module.md) and [ADR-0053](0053-docs-index-health-gate-and-sweep.md) in whole.
* Supersedes [ADR-0005](0005-adw-directory-config-per-target-repo.md) in part: `conditional_docs.md` is no longer one of the `.adw/` files.
* Supersedes [ADR-0027](0027-llm-diff-gate-for-chores.md) in part: a chore the diff gate escalates still runs the review loop, but there is no document phase to run.
* The module-to-ADR mapping (issue #940) has no record of its own; it was described only in `document.md` and in the docs-index modules, and ends with them.
* [ADR-0065](0065-specs-is-worktree-only-records-live-in-docs.md) stands. One of its drivers, that the docs-index gate holds `Decisions:` entries to record files, no longer applies; the records stay in `docs/adr/` regardless.
* [ADR-0052](0052-stateless-pipeline-agents.md) and [ADR-0066](0066-build-agents-implement-the-plan-and-nothing-else.md) are unchanged. The README rule is a bounded addition to what a build agent may touch, not an out-of-plan licence.
