# Regression Suite Audit

Audit a batch of Regression Suite scenarios. For each scenario, say whether its step code drives a Real Boundary or runs in-process, name the unit test that already asserts the same behaviour, and recommend keeping or removing it. The owner reads your audit in the audit issue and decides which scenarios stay. You decide nothing and change nothing.

## Variables

scenarios: $ARGUMENTS

`scenarios` is a JSON array. Each scenario is `{ "featurePath": "<path>", "scenarioName": "<name>" }`: the scenario named `scenarioName` in the Regression Suite feature file `featurePath`. You run in a checkout of the default branch.

## Instructions

1. Read `.adw/scenarios.md` for the Regression Scenario Directory, the Step Def Directory, the BDD Framework, the Real Boundaries and the Vocabulary Registry. Read `.adw/commands.md` (`## Run Tests`, `## Test Directory`) to find the unit tests.
2. For each scenario, find it in `featurePath`, read the step definitions behind each of its steps and follow them into the support code they call.
3. **Execution level.** Name the Real Boundary the traced step code drives: the real runtime, a real browser, the built artifact or a real command-line invocation in a separate process; in ADW's own repository, a real ADW process started through the hermetic subprocess harness. When `.adw/scenarios.md` declares `## Real Boundaries`, use one of the names listed there. Give `null` when the traced step code runs the code under test inside the test process, whatever its `@boundary-<name>` tag claims.
4. **Covering unit test.** For each scenario, search the unit tests for one that asserts the same behaviour as the scenario's Then steps. Name it as `<test file> — <test name>`, or give `null` when none does.
5. **Recommendation.** Use the rot rubric and the overlap check of the `promote-regression-vocabulary` skill:
   - `remove` when the scenario runs in-process and a unit test asserts the same behaviour.
   - `remove` when another Regression Suite scenario that drives a Real Boundary already guards the same behaviour.
   - `remove` when its step definitions rot by the rot rubric.
   - `keep` when it drives a Real Boundary and guards a behaviour whose breakage would be expensive and that no other regression scenario guards.
   - `keep` an in-process scenario that no unit test covers, and say in the reason that a unit test would replace it.
6. Write nothing and edit no file: no feature file, no step definition, no tag and no registry entry.

## Output

Respond with only a JSON array: no prose, no markdown fences, no preamble. Give one object per scenario, in the order the scenarios were given:

```json
[
  {
    "featurePath": "<the scenario's featurePath, exactly as given>",
    "scenarioName": "<the scenario's scenarioName, exactly as given>",
    "boundary": "<the Real Boundary the traced step code drives>",
    "coveringUnitTest": "<test file> — <test name>",
    "recommendation": "keep",
    "reason": "<why: what the traced step code drives, and what guards the same behaviour>"
  }
]
```

- `boundary` is `null` when the scenario runs in-process; `coveringUnitTest` is `null` when no unit test asserts the same behaviour.
- `recommendation` is `keep` or `remove`.
- Write `reason` as plain sentences of about 80 words that say what the traced step code drives. Inline code is allowed; headings, checkboxes and HTML comments are not.
