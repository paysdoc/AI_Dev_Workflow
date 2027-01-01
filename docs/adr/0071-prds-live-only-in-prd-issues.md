---
status: accepted
date: 2027-01-01
recorded: 2027-01-01
provenance:
  - kind: transcript
    source: "Claude Code session 7ffada98, grill of 2027-01-01"
supersedes: ["0065"]
superseded-by: []
---

# PRDs live only in PRD Issues, and ADW hands an issue its Parent PRD

## Context and Problem Statement

[ADR-0065](0065-specs-is-worktree-only-records-live-in-docs.md) put PRDs in `docs/prd/`. A session that cannot commit to the repository cannot put one there. On one target repository an online tool filed nine PRDs as issues instead, and the issues sliced from them named the PRD under `## Parent PRD`, by issue number, by a `docs/prd/` path, or both. Four of the nine cited a file that was never committed.

Two things were wrong. ADW worked the PRD issues as if they were features ([ADR-0070](0070-classification-may-opt-an-issue-out.md) covers that). And no phase ever read a Parent PRD, in either form: the planner receives the issue's own content and nothing tells any agent to follow the reference. The `prd-to-issues` skill tells authors to "reference specific sections of the parent PRD rather than duplicating content", so a sliced issue is incomplete without its PRD.

The decision covers where a PRD lives, how an issue names its PRD, and how the PRD reaches the agents that work the issue.

## Decision Drivers

* A session without commit access must be able to store a PRD where ADW can read it.
* One form to resolve, the same for online and local sessions.
* The issue stays the requirement that plan, alignment and review are held to.
* Prompt cost: the nine PRDs ran from 9 KB to 40 KB.

## Considered Options

Where a PRD lives:

* Either an issue or a `docs/prd/` file, with nothing mirroring one into the other.
* Always a file: ADW works a PRD issue as a job that commits it to `docs/prd/`.
* Always an issue.

What makes an issue a PRD's child:

* The `## Parent PRD` section in the child's body.
* A GitHub sub-issue link.

Authority of the Parent PRD:

* Background; the child issue stays the sole arbiter.
* A second source of requirements beside the issue.

Which agents receive it:

* Plan and scenario agents only.
* Those plus alignment and review.
* Every agent.

How it is delivered:

* ADW fetches it into a file in the worktree and gives the agent the path.
* The whole PRD is pasted into the prompt.
* The agent is told to fetch it itself.

A Parent PRD that does not resolve:

* Warn on the issue and proceed.
* Park the workflow.

The 23 PRD files already in this repository:

* Migrate each to a closed PRD Issue, rewrite the references, delete `docs/prd/`.
* Delete them and leave the links dead.
* Freeze them: no new files, the old ones stay.

## Decision Outcome

Chosen: always an issue; the body section; background; plan and scenario agents; a file in the worktree; warn and proceed; migrate.

* **PRD Issue.** A PRD lives in a PRD Issue: an opted-out issue whose body is a PRD. There are no PRD files. "Either form" was the first answer; the owner reversed it to move PRDs out of the repository and leave one form. The file option was rejected because every child would wait on a merge.
* **Writing one.** `write-a-prd` always files a PRD Issue, titled `PRD: <name>`, whose first line is `Not for ADW to implement: this Issue is a PRD.` A session that can label applies `adw:none` at creation. For one that cannot, Classification answers Opt-Out (ADR-0070). The title and first line are a convention the classifier prompt names; nothing parses them.
* **Parent PRD.** An issue names its Parent PRD as `#N` under `## Parent PRD`. Only the first reference counts, so an issue has at most one. Sub-issue links are not read: the online tool set them for six of the nine PRDs and dropped them for the last three, and the issue tracker port has no sub-issue support. `prd-to-issues` removes the file-path form from its template.
* **Authority.** The child issue stays the sole arbiter. The Parent PRD is background that explains what the issue cites; where they differ, the issue wins.
* **Delivery.** ADW fetches the body of the Parent PRD into a file in the worktree's ignored `specs/` directory and tells the plan agent and the scenario agent the path, with the instruction to read the sections the issue cites. No other agent receives it: build works from the plan, and review judges against the issue.
* **Unresolved.** A reference that does not resolve, a file path included, gets one warning line on the issue and the run proceeds. Parking would punish an issue that carries the PRD text in its own body. No code reads a PRD from a path.
* **Not a dependency.** The `## Parent PRD` section is removed before dependencies are extracted. A `#N` there triggers the LLM extractor, whose answer is a judgement; if it ever read the PRD Issue as a blocker the child would be deferred with only a log line, waiting on an issue that stays open until its children are done.
* **Migration.** Each of the 23 files under `docs/prd/` becomes a closed PRD Issue, created with `adw:none` in the same call so that ADW does not start on it. One chore then rewrites the references to `#N` and deletes the directory. The issues are created in an interactive session with the owner, tracked by an `adw:none` issue; the rewrite is ordinary chore work. Freezing was rejected because it removes nothing; deleting was rejected because it breaks the provenance of the decision records.

### Consequences

* Good, because any session that can open an issue can store a PRD where ADW reads it.
* Good, because the plan and scenario agents see the PRD a sliced issue depends on, which no agent did before.
* Good, because one reference form is resolved, by one code path.
* Bad, because PRDs leave the repository: they are not in a clone, not found by `grep`, and not versioned with the code. Nothing exports or backs them up.
* Bad, because a PRD Issue can be edited after its children are filed, and a child reads whatever it says on the day it is planned.
* Bad, because a target on a tracker without label support has no supported place for a PRD. The Jira adapter has no label methods.
* Bad, because the migration rewrites `provenance` sources in decision records that cite a `docs/prd/` path. That is outside what may change in an accepted record; it is accepted here once, as a change of address and not of content.

### Confirmation

No gate enforces this decision. Once built, the checks are: `git ls-files docs/prd` lists nothing; `git grep -n "docs/prd" -- .claude adws` finds nothing; `write-a-prd` names no file path; and the plan and scenario phases pass a Parent PRD path when the issue names one.

Checked against the code on 2027-01-01, before any change:

* `git grep -n "Parent PRD" -- adws .claude` finds one line, the template heading in `.claude/skills/prd-to-issues/SKILL.md`. No phase, agent or pipeline command reads the section.
* `.claude/skills/write-a-prd/SKILL.md` saves to `docs/prd/` and creates no issue. `prd-to-issues` accepts the parent as an issue number or a file path.
* `git ls-files docs/prd` lists 23 files. Outside that directory, `docs/prd` is named in 32 decision records, four regression features, two skills, `README.md` and `adws/README.md`.
* `adws/triggers/issueDependencies.ts` reads references under `## Dependencies`, `## Depends on` and `## Blocked by`, and sends any other `#N` to the LLM extractor.
* The `Issue` type of `@paysdoc/devplatform` 2.0.0 exposes labels, state and author; it has no parent, sub-issue or issue-type field.
* The nine PRD issues and their children on the target repository were read through the forge on 2027-01-01. None of about 35 children was deferred on its PRD issue.

## Divergence

Nothing in this decision is built. `write-a-prd` still writes a file, `docs/prd/` holds 23 files, no agent is given a Parent PRD, and the `## Parent PRD` section is not removed before dependency extraction. The section is deleted when the last of the issues that build it, the migration included, closes.

## More Information

* Supersedes [ADR-0065](0065-specs-is-worktree-only-records-live-in-docs.md) in part: PRDs no longer live in `docs/prd/`. Everything else in it stands, `docs/adr/` included.
* Depends on [ADR-0070](0070-classification-may-opt-an-issue-out.md) for the author who cannot label.
* The migration runs after the README trim of [ADR-0069](0069-issue-implementation-produces-code-not-documentation.md), which removes some of the references it would otherwise rewrite.
* Left unhandled on purpose: closing a PRD Issue when its children close; creating or repairing sub-issue links; a PRD amended after slicing; a Parent PRD in another repository; PRD Issues on Jira or GitLab; PRD files in target repositories; comments on a PRD Issue (only its body is delivered); caching a fetched PRD across siblings; checking that a Parent PRD carries `adw:none`; a size cap on the delivered PRD.
