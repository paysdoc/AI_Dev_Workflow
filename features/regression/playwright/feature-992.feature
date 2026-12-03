@regression @web-playwright-project
Feature: A "web" repository runs its Gherkin on a Playwright project that ADW owns and the framework upgrade installs in "features/"

  ADW's Playwright project is "features/package.json" and "features/playwright.config.ts", written from ADW's templates.
  The fresh-repository scenario installs that project from the npm registry with the real "npm" and "npx" and runs it
  in a real Chromium, so it needs network access; it is tagged host-only, and the Docker leg, whose image has neither, leaves it out.

  Background:
    Given the ADW codebase is checked out

  Scenario: In a "web" repository a scenario that fails in the JUnit report the Playwright run writes to ADW's path is a blocker failure for the issue's tag, although "npx playwright test" exits 0
    Given a workflow for issue 9922 whose worktree's ".adw/project.md" declares the application type "web"
    And the worktree's ".adw/commands.md" starts a dev server that answers on its health check path
    And the worktree holds a feature tagged "@adw-9922" in "features/per-issue/" and steps for it in "features/steps/"
    And "npx" is a stand-in that records each run, exits 0, and writes a JUnit report in which one scenario fails
    When the workflow's scenario test phase runs
    Then the scenario proof records a blocker failure for the tag "@adw-9922"

  @host-only
  Scenario: In a fresh "web" repository the framework upgrade initialised, a per-issue scenario run writes its JUnit report to ADW's path and an end-state image for the scenario that opens a page, and none for the one that does not
    Given a web application repository never initialised by ADW, whose dev server serves a page titled "Widgets" at "/" and answers "/health" with status 200
    And the "/adw_init" agent writes a complete ADW configuration whose ".adw/project.md" declares the application type "web" and whose ".adw/commands.md" starts that dev server
    And the framework upgrade has regenerated the repository's ADW configuration
    And a workflow for issue 9925 has a worktree checked out fresh from the regen commit
    And the worktree holds a feature tagged "@adw-9925" in "features/per-issue/" with these scenarios, and steps for them in "features/steps/" written with "createBdd()" from "playwright-bdd":
      | scenario                      | steps                                                                  |
      | The home page shows its title | open "/" with the "page" fixture and expect the title "Widgets"        |
      | The health endpoint answers   | request "/health" with the "request" fixture and expect the status 200 |
    When the workflow's scenario test phase runs
    Then the scenario proof records the tag "@adw-9925" as passed
    And the JUnit report of the run for the tag "@adw-9925" is at the path ADW gave it, and records these scenarios as passed:
      | scenario                      |
      | The home page shows its title |
      | The health endpoint answers   |
    And the JUnit report attaches exactly one image to "The home page shows its title", and that image is in the scenario proof's artifacts directory
    And the JUnit report attaches no image to "The health endpoint answers"
    And the dev server ADW started served "/" during the run
