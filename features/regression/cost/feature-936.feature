@regression @cost-records
Feature: Cost records hold the CLI's reported cost and the token estimates, and a release merge that touches a Worker deploys it

  Computed cost: local pricing tables, the source of truth. Reported cost: the CLI's own figure.

  Scenario: A release merge that changes neither a Worker nor the deploy workflow leaves both Workers out of the deployment
    Given a throwaway repository whose default branch is "dev" and whose "main" holds the previous release
    And a commit on "dev" that is not yet on "main" changes "README.md"
    When "dev" is merged into "main" with a merge commit, the way releases are merged
    And the change-detection step of the deploy workflow runs for the push of that merge to "main"
    Then the change detection leaves the "cost-api" Worker out of the deployment
    And the change detection leaves the "screenshot-router" Worker out of the deployment

  Scenario: A release that brings several pull requests marks a Worker changed by an earlier one, not only by the last
    Given a throwaway repository whose default branch is "dev" and whose "main" holds the previous release
    And a pull request that changes "workers/screenshot-router/src/index.ts" has been merged into "dev" with a merge commit
    And a later pull request that changes "README.md" has been merged into "dev" with a merge commit
    When "dev" is merged into "main" with a merge commit, the way releases are merged
    And the change-detection step of the deploy workflow runs for the push of that merge to "main"
    Then the change detection marks the "screenshot-router" Worker for deployment
    And the change detection leaves the "cost-api" Worker out of the deployment

  Scenario: A checkout that holds only the pushed merge commit never turns a Worker change into a silent skip
    Given a throwaway repository whose default branch is "dev" and whose "main" holds the previous release
    And a commit on "dev" that is not yet on "main" changes "workers/cost-api/wrangler.toml"
    When "dev" is merged into "main" with a merge commit, the way releases are merged
    And the change-detection step of the deploy workflow runs for the push of that merge to "main" in a checkout that holds only the pushed commit
    Then the change detection either fails or marks the "cost-api" Worker for deployment
