---
title: PR checks
description: How the PR checks workflow verifies only release candidates, how the required Merge requirements gate reports, how to reproduce it locally, and the advisory agent review.
lastVerified: 2026-12-12
paths:
  - .github/workflows/pr-checks.yml
  - .github/workflows/wachiman-review.yml
  - .github/wachiman.md
  - .wachiman.yml
  - lefthook.yml
  - scripts/check-workflow-eligibility.ts
  - scripts/verify-release.sh
  - CONTRIBUTING.md
---

## What it does

Every pull request into `main` gets a required status check, but only release candidates are
actually verified in GitHub Actions. A candidate is the pull request release-please opens (head
branch `release-please--branches--*`) or a manual dispatch of the workflow. Any other pull request,
stacked ones included, gets an immediate pass, so the author's local pre-push hook is its check.
A second, advisory reviewer (an AI agent) comments on ready pull requests but never blocks a merge.

## How it works

- **Classify first.** `Classify the change` (the `changes` job) runs on a non-draft revision or a
  dispatch. It outputs `release`, `docs_only`, `e2e`, the component `scope`, `desktop`, `workers` and
  the build, type and test filters. The component comes from the release-please branch suffix; an
  unknown one or a dispatch is `all`, so a wrong rule runs more, never less. The scope table is in
  the workflow header; what each scope verifies is in [Release pipeline](/deployment/release-pipeline/).
- **Verifying jobs** run side by side on Linux and all wait for `release == 'true'`:
  `Lint, format and workflow rules` (also runs `bun run check-workflows`), `Build and type-check`,
  `Workspace - unit tests`, `Desktop - unit tests (n/3)` (three shards), `Web and API - Workers
bundle` and `Documentation - build`. One collector, `All checks passed` (`verify`), gathers them.
- **Desktop E2E.** `Desktop - E2E tests (macOS)` (`e2e_desktop`) runs for desktop candidates that
  change more than documentation, and for a dispatch. The harness is described in
  [Desktop E2E harness](/testing/desktop-e2e-harness/).
- **The required check.** `Merge requirements` (`gate`) reports once per commit. For an ordinary pull
  request its condition reads `release == 'false'` and it passes at once. For a candidate it fails
  unless `verify` and the E2E (or a legitimate skip of it) succeeded. A draft or a superseded run
  stays silent, because the condition reads `needs.*.result` and never the draft flag.
- **Draft handling.** Release-please opens its PRs as drafts and rewrites them on every release-worthy
  merge. A draft starts no verification runner; marking it ready for review verifies it, and
  every later revision is re-verified with the superseded run cancelled. `Cancel verification when
returned to draft` cancels in-flight work when a PR goes back to draft.
- **Docs-only detection.** The change list is an allowlist: every path under `apps/documentation/` or
  ending in `.md` or `.mdx`, and fewer than 3000 files. An empty list or a dispatch counts as code.
  A docs-only candidate skips the E2E.
- **Local verification.** The lefthook pre-push hook runs only `bun run verify:local`: lint, format
  check, package builds and type checks, with no tests. `bun run
verify` is the full local definition of verified (workflow rules, lint, format check, `@kaipu/*`
  build, type check, tests). `bun run verify:release <component>` is one release scope. `ci.yml`,
  `ci-desktop.yml`, `ci-web.yml` and `ci-api.yml` run only on manual dispatch.
- **Agent review.** `wachiman-review.yml` calls the reusable workflow
  `niway-dev/wachiman/.github/workflows/review.yml@v1` (a floating tag) when a PR is opened, marked
  ready or pushed to, and on demand with a `/wachiman review` comment from the operator. Fork PRs are
  skipped. It runs with the operator `csdev19`, model `claude-sonnet-5-5`, effort high, no second-pass
  verifier, at most 5 USD per review and 8 USD per PR across automatic runs, using the
  `CLAUDE_CODE_OAUTH_TOKEN` secret. It posts inline review comments; the review focus is in
  `.github/wachiman.md` and `.wachiman.yml` sets `comments_point_to_docs: true`. Its engine lives in the
  `niway-dev/wachiman` repository, not here. (Not built: replies on review threads, because the caller
  has no `pull_request_review_comment` trigger.) `pullfrog.yml` is manual-only and unused.
- Pull requests come from collaborators only (`CONTRIBUTING.md`).

## Contracts

- **The required context is `Release candidate verified`**, not `Merge requirements`. The live `main
release` repository ruleset (checked with the GitHub API on 2026-12-12) still requires the old name,
  so the transitional job `legacy-gate` mirrors the gate's result under it. It stays until the ruleset
  requires `Merge requirements`.
- **No workflow-level path filter.** `scripts/check-workflow-eligibility.ts` fails if one appears.

## Decisions

- **Only release candidates are verified; ordinary pull requests get an immediate pass:** verifying every PR cost 1.5 to 2 minutes of Linux checks each and stacked PRs waited per layer. Consequence: `main` can be red between releases and the release PR is the gate. Measurements are in [CI usage baseline](/specs/2026-09-ci-usage-baseline/) and [CI minutes audit](/specs/2026-09-23-ci-minutes-audit/). _Rejected:_ verifying every PR with a narrowed E2E, skipping only docs-only PRs, unit tests in pre-push, and removing the required check. _Reopen when:_ a release PR fails on an ordinary-PR regression and finding the culprit takes more than one bisect (then add unit tests to pre-push first, per-PR Linux checks second), outside contributors' PRs are accepted, or a second person merges to `main` regularly.
- **The path filter is a job, never `on.pull_request.paths`:** a skipped workflow reports nothing, so the required check waits at Expected forever (the deadlock on PR #173). `scripts/check-workflow-eligibility.ts` enforces it. _Rejected:_ path-filtering the macOS job and having the gate read its output.
- **The required check reports exactly once per commit, from a run that decided:** GitHub takes the worst conclusion across check runs of one name, so a run with no verdict must stay silent.
- **`edited` is not a trigger:** its twin run verified nothing and reported every check skipped, and GitHub counts a skipped required check as passing (seen on PR #195, where a release PR could be merged unverified).
- **No `branches:` filter on the trigger:** a stacked PR targets the branch below it, so the required check stayed Expected and the stack could not merge (PR #347).
- **Parallel jobs gathered by one collector, `All checks passed`:** a single job took about 6 minutes. Jobs carry no prefix when they cover the whole workspace and `<scope> - <what>` otherwise.
- **The docs-site build is a job in the check:** nothing built it in CI, so pages that did not compile reached `main`.
- **Docs-only detection is an allowlist that fails toward running the E2E:** no app imports Markdown. _Reopen when:_ an app imports Markdown at build or run time, or a docs-only PR breaks the desktop app.
- **Light pre-push is the only check an ordinary PR gets:** the full E2E opened the app thirteen times and took the screen for half a minute per push.
- **Agent review is advisory, not a gate, and runs on every push to a ready PR:** the owner wants review without a gate, and on one PR three of six valid findings sat on fix commits pushed after the first review. _Rejected:_ a merge gate through the ruleset, and hosted review products (the owner wants control of prompt, cost rules and output). _Reopen when:_ `CONTRIBUTING.md` opens PRs to outside contributors, or a second collaborator joins.

## Gotchas

- A failed release gate is fixed forward with a patch release, never by deleting tags.
- Editing a PR body does not re-verify it, because `edited` is not a trigger.
- Do not delete `legacy-gate` or rename the gate before the ruleset changes: merges on `main` would wait on a name nothing reports.
