---
status: accepted
date: 2027-01-01
recorded: 2027-01-01
provenance:
  - kind: transcript
    source: "Claude Code session 7ffada98, grill of 2027-01-01"
supersedes: ["0041"]
superseded-by: []
---

# Classification may opt an issue out: the classifier answers Opt-Out and writes `adw:none`

## Context and Problem Statement

Under [ADR-0041](0041-label-based-classification.md) every new issue is worked unless it carries `adw:none`, and only someone who can set a label can opt an issue out. Some authors cannot. On one target repository an online tool without label access filed nine PRDs as issues between 2026-11-24 and 2026-12-13. ADW labelled every one `adw:feature` within 6 to 22 seconds and started a run; each time a person added `adw:none` by hand and cancelled the run. From the fourth PRD on, that person applied the label within 20 seconds of creation to beat the run. Once the tool posted a comment whose whole body was `## adw:none`, which ADW does not read.

The classifier prompt already had an answer for "none of the above" (`0`). The code did not honour it: an answer that names no issue type falls through to `/feature`.

The decision covers how an issue is opted out when its author cannot label it, and what Classification may answer.

## Decision Drivers

* No window in which a run starts before the opt-out is seen.
* One reader of issue text. ADR-0041 removed text-matched triggers because they misfired; a second text parser beside the classifier would be a second vector for the same class of fault.
* The four existing `adw:none` checks stay the single source of truth.
* A wrong decision must be visible and correctable.

## Considered Options

Who decides that an issue is not work:

* The author declares it in the issue's own text at creation.
* ADW infers it with no declaration.
* A follow-up comment directive such as `## adw:none`.

Where a text opt-out is decided:

* The classifier only: Classification gains an Opt-Out outcome.
* A fixed marker (`<!-- adw:none -->` on the first line of the body) read as a short-circuit inside classification, ahead of the LLM.
* Both the marker and a classifier outcome.
* A marker check outside classification.

Scope of the opt-out:

* Generic: any author may use it for any issue.
* PRD-only, for example a title that starts with `PRD:`.

What makes the classifier answer Opt-Out:

* Only an explicit statement by the author.
* An explicit statement, or an issue that is evidently a PRD.
* Anything the classifier judges not to be work.

What the new answer is called:

* An outcome of Classification that is not an Issue Type.
* A fifth Issue Type.

## Decision Outcome

Chosen: the author declares it; the classifier alone reads it; the opt-out is generic; the classifier answers Opt-Out on a statement or an evident PRD; Opt-Out is not an Issue Type.

* **Outcome.** Classification yields either an Issue Type or an Opt-Out. Issue Type stays the four kinds of work, each of which selects an orchestrator. An opted-out issue is one that carries `adw:none`, whether a person set the label or Classification did.
* **When.** The classifier answers Opt-Out when the issue says ADW must not work it, or when the issue is evidently a PRD ([ADR-0071](0071-prds-live-only-in-prd-issues.md)). It does not answer Opt-Out for an issue it merely cannot place; a vague request is still worked.
* **Record.** The verdict is written back as the `adw:none` label on the webhook path and on the cron path. No comment is posted. Nothing is started.
* **No syntax.** The declaration is a sentence, not a marker. Nothing parses the issue text except the classifier. The marker was the first proposal; the owner rejected it as a second vector beside a classifier that already reads the content. A judgement also tells a declaration from a mention, so an issue that quotes the convention does not opt itself out.
* **Labels still win.** An issue with a classification label is worked whatever its text says. Swapping `adw:none` for a classification label is how a person makes ADW work an issue it opted out.
* **Failure keeps its old meaning.** Output that cannot be parsed, and a classifier agent that fails, still fall back to `/feature`. Only an explicit Opt-Out answer opts out.
* **Label write failure.** If `adw:none` cannot be written, the cron remembers the verdict for the life of its process, so the issue is not classified again on every 20-second tick.

The comment directive was rejected because the run has already started by the time a comment arrives. The PRD-only rule was rejected because the missing capability is "cannot label", not "is a PRD", and because a title prefix is a substring trigger of the kind ADR-0041 removed.

### Consequences

* Good, because an author without label access can keep ADW off an issue, and the decision is made before anything is spawned.
* Good, because a PRD filed with no declaration at all is still recognised.
* Good, because a wrong Opt-Out is visible as a label and is undone by changing the label.
* Bad, because a must-not-run decision now rests on an LLM judgement. A missed Opt-Out starts a run, as before. A false Opt-Out leaves real work unworked behind a label, with no notification beyond the label.
* Bad, because a classifier failure on an issue that should be opted out still starts a run.
* Bad, because ADR-0041's title no longer tells the whole story: issue text still never triggers a workflow, but it can now suppress one.

### Confirmation

No gate enforces this decision. Once built, the checks are: `.claude/commands/classify_issue.md` names the Opt-Out answer and its two conditions; `adws/core/issueClassifier.ts` returns an outcome that is not one of `VALID_ISSUE_TYPES` for it; and the cron path writes `adw:none` as the webhook path does.

Checked against the code on 2027-01-01, before any change:

* `.claude/commands/classify_issue.md` line 21: "Respond with `0` if the issue isn't any of the above."
* `classifyWithIssueCommand` in `adws/core/issueClassifier.ts` matches only `VALID_ISSUE_TYPES`; any other output logs "Could not parse classification" and returns `/feature`, as does a failed agent.
* `git grep -ln optOut -- adws` outside tests lists `adwLabels.ts`, `cronIssueFilter.ts`, `cronLabelEligibility.ts`, `issueOpenedRouter.ts` and `webhookGatekeeper.ts`. All read labels; none reads issue text.
* The label write-back (`applyLabel` in `adws/triggers/webhookGatekeeper.ts`) runs on the `issues.opened` path only.
* The nine issues on the target repository were read through the forge on 2027-01-01: label events, their times and their actors are as stated above. ADW's own comments on them had been deleted, so what each run did before it was cancelled is not known.

## Divergence

Nothing in this decision is built. The classifier cannot answer Opt-Out, an answer of `0` still becomes `/feature`, and the cron path writes no label. The section is deleted when the issue that builds it closes.

## More Information

* Supersedes [ADR-0041](0041-label-based-classification.md) in part. Still in force: classification by `adw:*` labels, the label override, the routes on `issues.opened`, no text triggers. No longer true: that `adw:none` is set only by a person, and that an unlabelled issue is always worked.
* Left unhandled on purpose: a comment explaining an Opt-Out; any audit or notification of a false Opt-Out beyond the label; honouring a `## adw:none` comment.
* Related: [ADR-0012](0012-webhook-gatekeeper-cron-sweeper.md) (the cron as the safety net for a missed webhook), [ADR-0068](0068-promotion-by-nomination-and-human-decided-proposal.md) (issues ADW files and labels `adw:none` itself).
