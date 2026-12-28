---
title: PR checks
description: How the PR checks workflow verifies release candidates and pull requests from forks, how the security gate and required Merge requirements gate report, how to reproduce it locally, and the advisory agent review.
lastVerified: 2026-12-28
paths:
  - .github/workflows/pr-checks.yml
  - .github/workflows/wachiman-review.yml
  - .github/dependabot.yml
  - .github/wachiman.md
  - .wachiman.yml
  - lefthook.yml
  - scripts/security-gate.ts
  - scripts/security-gate.test.ts
  - scripts/check-workflow-eligibility.ts
  - scripts/collect-bundle-metrics.ts
  - scripts/collect-bundle-metrics.test.ts
  - scripts/deploy-worker.sh
  - scripts/verify-release.sh
  - apps/kaipu-record/playwright.config.ts
  - CONTRIBUTING.md
---

## What it does

Every pull request into `main` gets a required status check. Release candidates and pull requests
from forks are verified in GitHub Actions; an ordinary pull request from this repository, stacked
ones included, gets an immediate pass, so the author's local pre-push hook is its check. A candidate
is the pull request release-please opens (head branch `release-please--branches--*`) or a manual
dispatch of the workflow. A pull request is external when its head repository differs from this
repository, including an empty head repository (a deleted fork); an external pull request is never a
release candidate, even if its branch is named `release-please--branches--*`. Fork pull requests run
every Linux check, never the macOS E2E, an environment, a secret or a cache save; their workflow runs
wait for the maintainer's approval before they start. A second, advisory
reviewer (an AI agent) comments on ready pull requests from this repository but never blocks a merge,
and stays off for forks.

## How it works

- **Classify first.** `Classify the change` (the `changes` job) runs on a non-draft revision or a
  dispatch. It outputs `external`, `release`, `docs_only`, `e2e`, the component `scope`, `desktop`,
  `workers` and the build, type and test filters. An external pull request gets `release=false`,
  `scope=all`, `desktop=true`, `workers=true` and `e2e=false`, evaluated before release detection. The
  component comes from the release-please branch suffix; an unknown one or a dispatch is `all`, so a
  wrong rule runs more, never less. The scope table is in the workflow header; what each scope
  verifies is in [Release pipeline](/deployment/release-pipeline/).
- **Security gate.** `Security gate` (`security_gate`) runs for external pull requests only, before
  any dependency install or pull-request script. It checks out the pull request tree and the base
  commit in separate paths, both with `persist-credentials: false`, and runs the **base commit's
  copy** of `scripts/security-gate.ts` against the pull request tree. If the base commit has no copy
  of the script the job fails; there is no fallback to the pull request's copy. The gate checks only
  entries changed between base and pull request: hidden and bidirectional Unicode, new or changed
  symlinks and submodules, `pull_request_target` or `workflow_run` in a workflow (raw scan, comments
  and escapes included; bare CR, YAML tags and multiple documents are rejected), and lookalike
  letters or blank characters in code (letters are limited to Latin with diacritics, math Greek and
  CJK/Hangul/Kana; Cyrillic, fullwidth and lookalike Greek fail, and U+2800 and unusual spaces fail).
  Latin accents and the Greek symbols used by the translations and editor math (sigma, epsilon,
  delta) stay allowed; the zero-width joiner is allowed only inside an emoji in Markdown; `.icns`,
  `.mp4`, `.webm`, `.icc`, images and fonts are binary. Character problems are reported on added
  lines only, taken from the hunk line numbers of `git diff -U0 --no-renames <base>` (a new file:
  every line); line text is never compared, so a moved or duplicated line counts as added and a
  pre-existing problem on an untouched line stays silent. It prints a warning, not a failure, for
  changed files that decide what CI runs: `.github/**`, `scripts/**`, `apps/*/scripts/**`, any
  `package.json`, `bun.lock`, `bunfig.toml`, `turbo.json`, `wrangler.jsonc`, `tsconfig*.json`,
  `.npmrc`, `.gitattributes`, `.gitmodules`, `patches/**`, lint/format configs, vite,
  `electron.vite` and astro configs and test-runner configs. **Honest limit:** a fork can edit the
  workflow that judges it, because GitHub runs the workflow from the pull request's merge commit.
  What protects the repository is owner approval before any run, no secrets, a read-only token and
  the owner reading the diff; the gate does not prevent a fork from editing the workflow.
- **Verifying jobs** run side by side on Linux. Release candidates run them when `release == 'true'`;
  external pull requests run all of them (`scope=all`) only after `security_gate` succeeded:
  `Lint, format and workflow rules` (also runs `bun run check-workflows`, including the security-gate
  tests), `Build and type-check`, `Workspace - unit tests`, `Desktop - unit tests (n/3)` (three
  shards), `Web and API - Workers bundle` and `Documentation - build`. Only desktop shard `1/3`
  installs `ffmpeg` and runs the A/V sync unit test (`e2e/helpers/av-sync.test.ts`); the sharded run
  excludes it so the other two shards do not pay for the install. One collector, `All checks
passed` (`verify`), gathers them. External runs use `actions/cache/restore` and never the saving
  `actions/cache` action, so a fork cannot fill the shared 10 GB cache budget; fork-capable checkouts
  set `persist-credentials: false` unless `external == 'false'` (fail closed when the output is
  empty), every step that runs pull request code has a `timeout-minutes`, and a fork pull request
  sees no secret and no `environment:`. Every job-level concurrency group in the verification
  chain appends the run id when the pull request is external, so concurrency never cancels an
  external run and returns a failure on a healthy commit; `cancel-superseded` leaves them alone.
  A cancelled or timed-out part, a failed or cancelled `changes` job and a cancelled whole run are
  failures for an external pull request: `verify` fails on any non-success part and the gate
  reports it. `cache-cleanup.yml` skips forks (their token is read-only, so closing would fail with 403) and `text-recognition-windows.yml` skips forks because it runs pull request code without
  the gate.
- **Desktop E2E.** `Desktop - E2E tests (macOS)` (`e2e_desktop`) runs for desktop candidates that
  change more than documentation, and for a dispatch; never for a fork pull request (it requires both
  `external == 'false'` and `e2e == 'true'`). Its build step runs `bun run build:native-capture` and
  `bunx electron-vite build` directly instead of `bun run build`, because the parallel `types` job
  already type-checks `kaipu-record...` and `gate` requires `types`; this builds the same `out/`
  bundle without repeating `check-types`. The harness is described in
  [Desktop E2E harness](/testing/desktop-e2e-harness/).
- **Bundle size and test timing artifacts.** Verified runs emit advisory data without changing the
  verdict. `bundles` builds the web app and API, dry-runs both Workers with
  `scripts/deploy-worker.sh --dry-run --outdir <dir>` (the production deploy path rejects
  `--outdir`), and runs `scripts/collect-bundle-metrics.ts` over the API Worker bundle, the web
  Worker bundle and `apps/web-hono/dist/client/`. `e2e_desktop` runs the same collector over the
  Electron `apps/kaipu-record/out/` bundle after building it. Each run writes
  `bundle-metrics.json` plus a Markdown table appended to `$GITHUB_STEP_SUMMARY`, and uploads an
  artifact (`bundle-metrics-web-api` or `bundle-metrics-electron`); files are matched by hash-normalized
  names (`index-BDdoD2bo.js` to `index.js`) with raw and gzip level 9 byte counts, and `--compare`
  adds a delta table against a previous JSON file. Desktop unit shards keep `--reporter=default` and
  add `--reporter=json --outputFile=...`, uploading unique artifacts
  `vitest-desktop-shard-1`, `vitest-desktop-shard-2` and `vitest-desktop-shard-3`; shard `1/3`
  also uploads the A/V sync run in its artifact. `e2e_desktop` adds a Playwright JSON reporter
  (`test-results/playwright-results.json`) beside `list` when `CI` is set and uploads it as
  `playwright-results-pr`. The bundle collection and artifact upload steps are non-blocking
  (`continue-on-error: true`); the Vitest and Playwright JSON reporter flags run inside the
  gating test steps, so a reporter failure there fails the check.
- **The required check.** `Merge requirements` (`gate`) reports once per commit. For an ordinary pull
  request from this repository its condition reads `release == 'false'` and `external == 'false'` and
  it passes at once. For a candidate it fails unless `verify` and the E2E (or a legitimate skip of it)
  succeeded. An external pull request is decided from the event itself (the head repository differs
  from this one), not from `needs.changes`, which is empty when `changes` was cancelled; the gate
  runs with `always()` for a ready external pull request and reports FAILURE on anything other than
  `verify == success` (`verify` cancelled, skipped or timed out, a cancelled whole run, or a failed
  or cancelled `changes` job). In `verify`, a failed or skipped `security_gate` and any non-success
  part are failures. The transitional alias `Release candidate verified` (`legacy-gate`) mirrors
  the gate and reports failure for an external pull request even when the gate was cancelled,
  skipped or timed out. An external draft stays silent; owner and release paths keep reading
  `needs.*.result` and stay silent for a draft or superseded run.
- **Draft handling.** Release-please opens its PRs as drafts and rewrites them on every release-worthy
  merge. A draft starts no verification runner; marking it ready for review verifies it, and
  every later revision is re-verified with the superseded run cancelled. `Cancel verification when
returned to draft` cancels in-flight owner and release verification when a PR goes back to draft;
  external runs carry their run id in the concurrency group and are never cancelled by concurrency.
- **Docs-only detection.** The change list is an allowlist: every path under `apps/documentation/` or
  ending in `.md` or `.mdx`, and fewer than 3000 files. An empty list or a dispatch counts as code.
  A docs-only candidate skips the E2E; an external pull request never runs the E2E either.
- **Local verification.** The lefthook pre-push hook runs only `bun run verify:local`: lint, format
  check, package builds and type checks, with no tests. `bun run
verify` is the full local definition of verified (workflow rules, lint, format check, `@kaipu/*`
  build, type check, tests). `bun run verify:release <component>` is one release scope. `ci.yml`,
  `ci-desktop.yml`, `ci-web.yml` and `ci-api.yml` run only on manual dispatch.
- **Dependency updates.** `.github/dependabot.yml` updates `github-actions` only, weekly, grouped
  into one pull request, with a 7-day cooldown.
- **Agent review.** `wachiman-review.yml` calls the reusable workflow
  `niway-dev/wachiman/.github/workflows/wachiman-platform.yml` pinned to the full commit
  `2ee29b5382b53fbe7ae1d1c852c772e883d70f10` (v2.0.0-beta.5) when a PR is opened, marked ready or
  pushed to, and on the comment triggers. It runs with the operator `csdev19`, context LSP on, the
  ledger enrollment and `max_daily_runs: 100`, using the `CLAUDE_CODE_OAUTH_TOKEN` secret; v2 defaults
  apply (Patrol v2, Context Graph, Adaptive Squad, verifier on, memory proposals on, $10/$20 safety
  fuses). It posts inline review comments; the review focus is in `.github/wachiman.md` and
  `.wachiman.yml` sets `comments_point_to_docs: true`. Its engine lives in the `niway-dev/wachiman`
  repository, not here. The called workflow excludes fork pull requests (head repository must be this
  repository) and re-checks head ownership on the on-demand path, so **Wachiman stays off for forks**
  and the owner reviews those pull requests. Wachiman is the only agent review.
- **Pull requests from outside contributors come from forks**, and every workflow run waits for
  the maintainer's approval (the repository requires it for all outside contributors); [`CONTRIBUTING.md`](https://github.com/niway-dev/kaipu-record/blob/main/CONTRIBUTING.md)
  is the contributor guide.

## Maintainer checklist

Before approving a workflow run for a fork pull request (**Approve and run**), read its changes
to `.github/**`, `scripts/**`, `package.json`, `bun.lock`, `patches/**` and test configs: those
files decide what CI runs, and the security gate warns about them without blocking them.

Before merging a fork pull request, check that:

- the [CLA](https://github.com/niway-dev/kaipu-record/blob/main/CLA.md#how-to-sign) comment is
  present on the author's first pull request;
- the author disclosed whether an AI tool wrote part of the change and confirmed they ran it;
- the pull request links the issue it resolves.

## Contracts

- **The required context is `Release candidate verified`**, not `Merge requirements`. The live `main
release` repository ruleset (checked with the GitHub API on 2026-12-12) still requires the old name,
  so the transitional job `legacy-gate` mirrors the gate's result under it. It stays until the ruleset
  requires `Merge requirements`.
- **No workflow-level path filter.** `scripts/check-workflow-eligibility.ts` fails if one appears.

## Decisions

- **Release candidates and pull requests from forks are verified; an ordinary pull request from this repository gets an immediate pass:** verifying every PR cost 1.5 to 2 minutes of Linux checks each and stacked PRs waited per layer. A release candidate still verifies its release scope; a fork PR verifies every Linux check after the security gate and never the macOS E2E, an environment, a secret or a cache save. The owner's own PRs keep the pre-push hook so the release PR remains the gate. Consequence: `main` can be red between releases for the owner's PRs. Measurements are in [CI usage baseline](/specs/2026-09-ci-usage-baseline/) and [CI minutes audit](/specs/2026-09-23-ci-minutes-audit/). This rewrote the earlier "only release candidates are verified" rule: forks can open pull requests, so they are checked. _Rejected:_ verifying every PR with a narrowed E2E, skipping only docs-only PRs, unit tests in pre-push, removing the required check, and skipping checks for forks. _Reopen when:_ fork checks become frequent enough to split the owner's and forks' paths, a release PR fails on an ordinary-PR regression and finding the culprit takes more than one bisect, or a second person merges to `main` regularly.
- **An external pull request runs the base commit's security gate, and only on changed entries:** the fork is decided by the head repository before release detection, the base script is required (no fallback to the pull request's copy), and the gate checks only entries changed from base so existing Spanish copy, math symbols and skill symlinks are not false hits; character problems are reported on added lines from the diff hunks, never suppressed by equal line text. The gate reads the committed blobs and diffs them with `--text`, so the pull request's `.gitattributes` or a NUL byte cannot hide a file. Caches are restore-only, credentials are not persisted unless `external == 'false'`, concurrency never cancels an external run, and no environment or secret reaches fork code. _Rejected:_ trusting the pull request's own gate copy, scanning the whole tree, suppressing a line because its text exists in base, cancelling external runs by concurrency, using `pull_request_target` or `workflow_run`, and running the macOS E2E for forks. _Reopen when:_ a real fork pull request shows a false positive or a delegate/secret-free path makes macOS verification safe for forks.
- **The path filter is a job, never `on.pull_request.paths`:** a skipped workflow reports nothing, so the required check waits at Expected forever (the deadlock on PR #173). `scripts/check-workflow-eligibility.ts` enforces it. _Rejected:_ path-filtering the macOS job and having the gate read its output.
- **The required check reports exactly once per commit, from a run that decided:** GitHub takes the worst conclusion across check runs of one name, so a run with no verdict must stay silent.
- **`edited` is not a trigger:** its twin run verified nothing and reported every check skipped, and GitHub counts a skipped required check as passing (seen on PR #195, where a release PR could be merged unverified).
- **No `branches:` filter on the trigger:** a stacked PR targets the branch below it, so the required check stayed Expected and the stack could not merge (PR #347).
- **Parallel jobs gathered by one collector, `All checks passed`:** a single job took about 6 minutes. Jobs carry no prefix when they cover the whole workspace and `<scope> - <what>` otherwise.
- **The docs-site build is a job in the check:** nothing built it in CI, so pages that did not compile reached `main`.
- **Docs-only detection is an allowlist that fails toward running the E2E:** no app imports Markdown. _Reopen when:_ an app imports Markdown at build or run time, or a docs-only PR breaks the desktop app.
- **Light pre-push is the only check an ordinary PR gets:** the full E2E opened the app thirteen times and took the screen for half a minute per push.
- **Agent review is advisory, not a gate, and runs on every push to a ready PR from this repository; it stays off for forks:** the owner wants review without a gate, and on one PR three of six valid findings sat on fix commits pushed after the first review. Fork pull requests get no repository secrets and the called workflow excludes them, so the owner reviews fork pull requests. _Rejected:_ a merge gate through the ruleset, hosted review products (the owner wants control of prompt, cost rules and output), and running Wachiman on forks. _Reopen when:_ the owner wants fork reviews and a secret-free review path exists, or a second collaborator joins.
- **Bundle size and test timing artifacts are advisory and run only on verified jobs, never on ordinary PRs:** the approved Option A keeps the existing release-candidate, `workflow_dispatch` and fork paths unchanged and adds machine-readable JSON plus `$GITHUB_STEP_SUMMARY` tables inside `pr-checks.yml`, so ordinary pull requests pay no extra CI minutes; the bundle collection and artifact upload steps are non-blocking (`continue-on-error: true`), while the Vitest and Playwright JSON reporter flags run inside the gating test steps. _Rejected:_ a separate metrics workflow, blocking size thresholds, and running artifacts on ordinary PRs. _Reopen when:_ bundle or test-time regressions need a blocking budget, or another workflow needs the same metrics.

## Gotchas

- A failed release gate is fixed forward with a patch release, never by deleting tags.
- Editing a PR body does not re-verify it, because `edited` is not a trigger.
- Changing a PR's base branch is an edit too, so the verdict computed against the old base stays. Push a commit before merging a retargeted fork PR.
- A fork run that failed because a job did not finish is recovered with **Re-run failed jobs** on that run, or with a new commit. A second run on the same commit does not clear the earlier failure.
- Do not delete `legacy-gate` or rename the gate before the ruleset changes: merges on `main` would wait on a name nothing reports.
- A fork pull request can edit the workflow that judges it; the security gate checks content, not the workflow's own integrity. The protections are owner approval before any run, no secrets, a read-only token and reading the diff.
