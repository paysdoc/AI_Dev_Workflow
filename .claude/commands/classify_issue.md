---
target: false
---
# Github Issue Command Selection

Based on the `Github Issue` below, follow the `Instructions` to select the appropriate command to execute based on the `Command Mapping`.

## Instructions

- Based on the details in the `Github Issue`, select the appropriate command to execute.
- CRITICAL: Respond exclusively with '/' followed by the command to execute based on the `Command Mapping` below.
- Use the command mapping to help you decide which command to respond with.
- Don't examine the codebase just focus on the `Github Issue` and the `Command Mapping` below to determine the appropriate command to execute.

## Command Mapping

- Respond with `/bug` if the issue is a bug.
- Respond with `/feature` if the issue is a feature.
- Respond with `/pr_review` if the issue is requesting a PR review, code review, or review-related changes.
- Respond with `/chore` ONLY when the issue **explicitly** requests `/chore`, or when the changes are strictly config-only, documentation-only, dependency bumps, or CI/CD pipeline changes with no application logic impact. Do NOT use `/chore` for issues that touch application logic, even if they seem like maintenance. If there is any doubt, prefer `/bug` or `/feature` over `/chore`.
- Respond with `/opt_out` ONLY when one of these two conditions holds:
  1. The issue states that ADW must not work it.
  2. The issue is evidently a PRD rather than a request for work. The clearest case is the PRD Issue convention: the title is `PRD: <name>` and the first line of the body is `Not for ADW to implement: this Issue is a PRD.`
- An issue you cannot place is still work. Never respond with `/opt_out` because an issue is vague, unusual or fits none of the commands above: respond with the closest command, and with `/feature` when none is closer.
- Mentioning or quoting the convention is not a declaration. An issue that talks about opting out, or quotes the PRD Issue title or first line (for example, one that asks to change how ADW treats PRD Issues), is work: respond with `/bug`, `/feature`, `/pr_review` or `/chore`.

## Github Issue

$ARGUMENTS