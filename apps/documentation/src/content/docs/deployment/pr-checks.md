---
title: PR checks
description: How pull requests into main are verified, the fork security gate, the required check and the advisory agent review.
lastVerified: 2026-12-30
paths:
  - .github/workflows/pr-checks.yml
  - .github/workflows/wachiman-review.yml
  - .github/dependabot.yml
  - .github/wachiman.md
  - .wachiman.yml
  - lefthook.yml
  - package.json
  - scripts/check-feature-docs.ts
  - scripts/security-gate.ts
  - scripts/security-gate.test.ts
  - scripts/check-workflow-eligibility.ts
  - scripts/verify-release.sh
  - CONTRIBUTING.md
---

## What it does

Every pull request into `main` gets a required status check. Release candidates (release-please's `release-please--branches--*` PR, or a manual dispatch) and pull requests from forks are verified in GitHub Actions; an ordinary PR from this repository, stacked ones included, passes at once, and the author's pre-push hook is its check. A PR is external when its head repository differs from this one (an empty one, a deleted fork, counts), and is never a release candidate, whatever its branch name. An AI agent comments on ready PRs from this repository, never blocks a merge, and stays off for forks.

## How it works

- **Classify.** `Classify the change` (`changes`, non-draft revision or dispatch) decides `external` before release detection, then `release`, `docs_only`, `e2e`, `scope` and the filters. External means `release=false`, `scope=all`, no E2E. The scope comes from the release branch suffix (`web`, `ops`, `cloud`, `desktop`); an unknown one or a dispatch is `all`, so a wrong rule runs more. What each scope verifies is in [Release pipeline](/deployment/release-pipeline/).
- **Security gate** (`security_gate`, external only) runs before any install or PR script: two checkouts (PR tree and base commit, no persisted credentials), then the **base commit's** copy of `scripts/security-gate.ts` against the PR tree. No base copy means failure.
- **Verify** (Linux, in parallel): lint/format/workflow rules (includes `bun run check-workflows` and the gate's tests), build and type-check, workspace tests, desktop tests (3 shards; only shard `1/3` installs `ffmpeg` and runs `e2e/helpers/av-sync.test.ts`, which the sharded run excludes), Workers bundle, docs build. `All checks passed` (`verify`) collects them.
- **Drafts.** release-please opens its PRs as drafts and rewrites them on each release-worthy merge. A draft starts no verification; marking it ready verifies it, and each later revision cancels the superseded run.
- **Desktop E2E** (macOS, [harness](/testing/desktop-e2e-harness/)) runs for desktop candidates that change more than docs, and for a dispatch. Its build runs `bun run build:native-capture` and `bunx electron-vite build` directly instead of `bun run build`, avoiding duplicate `check-types` because parallel `types` already type-checks `kaipu-record...` and `gate` requires `types`.
- **`Merge requirements`** (`gate`) reports the verdict, or passes at once for an ordinary PR.
- **Local.** The pre-push hook runs only `bun run verify:local` (living-docs check, lint, format check, `@kaipu/*` builds, type check; no tests). `bun run verify` adds workflow rules and tests; `bun run verify:release <component>` is one release scope. `ci.yml`, `ci-desktop.yml`, `ci-web.yml` and `ci-api.yml` are manual dispatch only.
- **Dependencies.** Dependabot updates `github-actions` only: weekly, one grouped PR, 7-day cooldown.
- **Agent review.** `wachiman-review.yml` calls `niway-dev/wachiman`'s platform workflow, pinned to a full SHA (v2.0.0-beta.5), on PR open, ready, push and comment triggers. Focus is in `.github/wachiman.md`, settings in `.wachiman.yml`. It runs as operator `csdev19` with `CLAUDE_CODE_OAUTH_TOKEN` and `max_daily_runs: 100`; the engine lives in `niway-dev/wachiman`, whose workflow excludes fork PRs, also on demand. It is the only agent review.

## Contracts

- **The required context is `Release candidate verified`**, not `Merge requirements`: the `main release` ruleset still required the old name (GitHub API, 2026-12-12), so `legacy-gate` mirrors the gate until the ruleset changes. It reports failure for an external PR even when the gate was cancelled, skipped or timed out.
- **External PRs fail closed.** A failed or skipped `security_gate`, any non-success part, a failed or cancelled `changes` job or a cancelled run is a FAILURE; the gate decides externality from the event, not from `needs.changes`. An external draft stays silent.
- **External runs get nothing to steal or spoil:** no secret, no `environment:`, no macOS E2E, restore-only caches (never the saving action), `persist-credentials: false` unless `external == 'false'`, a `timeout-minutes` on every step that runs PR code, and the run id in every verification concurrency group, so nothing cancels them.
- **Other workflows:** `cache-cleanup.yml` skips forks (their read-only token would 403), and `text-recognition-windows.yml` and `transcription-windows.yml` skip them because they run PR code without the gate.
- **The gate checks only entries changed from base:** hidden and bidirectional Unicode, new or changed symlinks and submodules, `pull_request_target` or `workflow_run` in a workflow (raw scan; bare CR, YAML tags and multiple documents rejected), and lookalike letters or blank characters in code (Cyrillic, fullwidth, lookalike Greek, U+2800, unusual spaces). Latin with diacritics, math Greek and CJK/Hangul/Kana pass; zero-width joiners only inside emoji in Markdown; images, fonts and media are binary. Character problems count on added lines only (`git diff -U0`).
- **It warns, not fails,** on changed files that decide what CI runs (`.github/**`, `scripts/**`, manifests, lockfile, `patches/**`, build, lint and test configs).
- **Honest limit:** GitHub runs the workflow from the PR's merge commit, so a fork can edit the workflow that judges it. The protection is owner approval before any run, no secrets, a read-only token and reading the diff.
- **Before Approve and run**, read the fork's changes to `.github/**`, `scripts/**`, `package.json`, `bun.lock`, `patches/**` and test configs. All outside contributors need that approval ([CONTRIBUTING](https://github.com/niway-dev/kaipu-record/blob/main/CONTRIBUTING.md)).
- **Before merging a fork PR:** the [CLA](https://github.com/niway-dev/kaipu-record/blob/main/CLA.md#how-to-sign) comment on a first PR, AI use disclosed and the change run by the author, a person behind it ([contribution policy](/marketing/open-source/#contribution-policy)), and the resolved issue linked.

## Decisions

- **Verify release candidates and forks; pass ordinary PRs at once.** Verifying every PR cost 1.5 to 2 minutes of Linux each and stacks waited per layer ([baseline](/specs/2026-09-ci-usage-baseline/), [audit](/specs/2026-09-23-ci-minutes-audit/)). So `main` can be red between releases. _Rejected:_ verifying every PR with a narrowed E2E, skipping only docs-only PRs, unit tests in pre-push, removing the required check, skipping forks. _Reopen when:_ fork checks become frequent enough to split the paths, finding an ordinary-PR regression from a release PR takes more than one bisect, or a second person merges regularly.
- **Fork PRs run the base commit's gate, on changed entries only,** so existing Spanish copy, math symbols and skill symlinks are not false hits. It reads committed blobs with `--text`, so `.gitattributes` or a NUL byte cannot hide a file. _Rejected:_ the PR's own gate copy, whole-tree scans, suppressing a line because its text exists in base, concurrency cancellation, `pull_request_target`/`workflow_run`, E2E for forks. _Reopen when:_ a real false positive appears or a secret-free path makes macOS safe for forks.
- **The path filter is a job, never `on.pull_request.paths`:** a skipped workflow reports nothing and the required check waits forever (PR #173). `check-workflow-eligibility.ts` enforces it. _Rejected:_ path-filtering the macOS job and reading its output. _Reopen when:_ GitHub reports a skipped workflow as a verdict.
- **One verdict per commit, no `edited` trigger, no `branches:` filter.** A run with no verdict stays silent (GitHub takes the worst of one name). `edited` started a twin run that skipped everything, which counts as passing (PR #195). A branch filter left stacked PRs at Expected (PR #347). _Rejected:_ both triggers. _Reopen when:_ GitHub stops counting skipped as passing.
- **Parallel jobs behind one collector,** including a docs build so broken pages cannot reach `main`. _Rejected:_ one job (about 6 minutes). _Reopen when:_ the split costs more runner minutes than it saves time.
- **Docs-only is an allowlist** (`apps/documentation/`, `*.md`, `*.mdx`, under 3000 files) that fails toward running the E2E. _Reopen when:_ an app imports Markdown, or a docs-only PR breaks the desktop app.
- **Pre-push stays light.** _Rejected:_ the E2E on push (13 app launches, half a minute of screen). _Reopen when:_ it can run without taking the screen.
- **Agent review is advisory, on every push to a ready own-repo PR** (on one PR, 3 of 6 valid findings sat on later fix commits). _Rejected:_ a ruleset gate, hosted review products, running on forks. _Reopen when:_ fork reviews get a secret-free path, or a second collaborator joins.

## Gotchas

- A failed release gate is fixed forward with a patch release, never by deleting tags.
- Editing a PR body or retargeting its base does not re-verify; push a commit before merging a retargeted fork PR.
- A returned-to-draft PR has its owner or release verification cancelled; mark it ready again.
- A fork run with an unfinished job needs **Re-run failed jobs** or a new commit; a second run on the same commit does not clear the earlier failure.
- Do not delete `legacy-gate` or rename the gate before the ruleset changes: merges would wait on a name nothing reports.
