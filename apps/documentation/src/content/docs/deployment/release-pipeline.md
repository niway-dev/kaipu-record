---
title: Release pipeline
description: Release-please PR readiness, what a release candidate verifies, the tag workflows, and the desktop release with one build job per OS and one publisher.
lastVerified: 2026-12-31
paths:
  - .github/workflows/pr-checks.yml
  - .github/workflows/release-desktop.yml
  - .github/workflows/release-web.yml
  - .github/workflows/release-ops.yml
  - .github/workflows/release-please.yml
  - release-please-config.json
  - scripts/verify-release.sh
  - scripts/check-workflow-eligibility.ts
  - scripts/check-release-workflow.ts
  - apps/kaipu-record/electron-builder.yml
  - apps/kaipu-record/scripts/sign-windows.cjs
---

## What it does

release-please keeps one release pull request per component (desktop, web, ops, cloud). While it is a
draft it only accumulates commits and nothing verifies it. Marking it Ready starts verification of
what that release ships; merging creates the tag, and the tag workflow verifies the same scope again
before publishing. Tag patterns, domains and environments: [CI/CD pipelines](/deployment/ci-cd-pipelines/);
the PR gate: [PR checks](/deployment/pr-checks/).

## How it works

- **Draft versus Ready.** `release-please-config.json` sets `draft-pull-request: true`. Branches are
  named `release-please--branches--*` with a `--components--<web|ops|cloud|desktop>` suffix, which sets
  the scope. `PR checks` runs on `opened`, `reopened`, `synchronize`, `ready_for_review` and
  `converted_to_draft`, plus `workflow_dispatch`. There are no label triggers. The `changes` job only
  runs for a non-draft PR, so a draft boots no verification runner. Returning a PR to draft runs
  `Cancel verification when returned to draft`, which joins group `verify-pr-<n>` and cancels the run.
- **Cancellation is per job.** Concurrency groups sit on the expensive jobs, not on the workflow, so an
  irrelevant event cannot start a run that cancels a valid verification.
- **Classification.** `Classify the change` (job id `changes`) sets the scope and which jobs run. An
  ordinary PR is not a release candidate and gets an immediate pass from the gate. A candidate
  verifies its component plus that component's workspace dependencies: build filters `web-hono^...`,
  `ops^...`, `@kaipu/cloud^...` or `kaipu-record^...`, with the app itself added for type-checking. A
  manual dispatch, or an unknown component name, runs scope `all`, so a wrong rule runs more, never
  less. Lint, format, workflow rules and the docs build run for every scope.
- **Desktop E2E on the candidate.** Job `Desktop - E2E tests (macOS)` (`e2e_desktop`, `macos-latest`,
  environment `testing`) runs for desktop and `all` scopes unless the change is docs-only. It rebuilds
  the native dependencies first and uploads `playwright-report-pr` on failure. The gate fails if the
  E2E failed, was cancelled, or never ran; a skip is accepted only when `changes.e2e` is `false`. The
  suite itself is described in the [desktop E2E harness](/testing/desktop-e2e-harness/).
- **Tag workflows.** `release-web.yml`, `release-ops.yml`, `release-cloud.yml` and `release-desktop.yml` each start with a
  `verify` job that runs `bun run verify:release <component>` (`scripts/verify-release.sh`): repo-wide
  workflow checks, lint and format, the component's package builds, then type-check and tests for the
  component plus its dependencies, on the exact tagged SHA. The desktop run is unsharded because the
  tag workflow has one Linux runner. The docs build is PR-only.
- **Desktop release.** `Release Desktop` runs `verify`, then `build-mac`, `build-win` and
  `build-linux` in parallel, then `publish`. `build-mac` rebuilds the native dependencies, builds, runs
  the E2E against that build, and only then runs `Sign, notarize & package`. `build-win` (`windows-latest`)
  builds the NSIS installer; `build-linux` (`ubuntu-22.04`) builds the AppImage, `.deb`, `.rpm` and
  `latest-linux.yml`. Each build job uploads one artifact (`desktop-mac`, `desktop-win`,
  `desktop-linux`). `publish` needs all three, runs only on a tag (`startsWith(github.ref, 'refs/tags/')`,
  so a manual dispatch never releases), pushes to R2 (`updates/`, `download/<version>/`,
  `download/latest/`, then prunes old versions) and makes the only `softprops/action-gh-release` call, with
  `prerelease: true` until a person promotes it: `gh release edit desktop-v<version> --prerelease=false --latest`.
- **Windows signing is a hook.** `electron-builder.yml` sets `win.signtoolOptions.sign` to
  `scripts/sign-windows.cjs`. Without `WIN_SIGN_VENDOR` it warns and skips; stray signing vars without
  a vendor, or an unknown vendor, throw. `azure` and `sslcom` only validate inputs and fail. The first
  Windows beta ships unsigned; signing is pending via SignPath ([Windows beta](/backlog/windows-beta/)).

## Contracts

- **A publishing workflow never publishes without verification on the same SHA.** The release
  workflows keep their own `verify` job even though the PR gate already ran.
- **The required check reports exactly once per commit, from the run that decided.** The gate's
  condition reads `needs.*.result`, never the event shape or the draft state;
  `scripts/check-workflow-eligibility.ts` enforces it.
- **One publisher, enforced.** `scripts/check-release-workflow.ts` (run by `bun run check-workflows`)
  pins one release step in `publish`, the tag gate, the three `needs` and the native rebuild per build job.
- **Windows and Linux are not E2E-verified.** The macOS suite is the only desktop E2E gate; the others
  rely on their build and manual QA ([Linux desktop](/backlog/linux-desktop/)).

## Decisions

- **Draft means accumulating, Ready means verify; a draft starts no verification runner:** a label
  trigger caused unrelated runs on a stacked PR (runs 13 and 16 of PR #165). _Rejected:_ a `verify`
  label, a source-branch ruleset, and dropping the gate. _Reopen when:_ an unverified revision can
  merge, the same-SHA or cancellation lifecycle misbehaves, a second collaborator needs ordinary cloud
  verification, or the gate's cost justifies another mechanism.
- **Eligibility is decided at job level:** no runner boots just to say "not ready". The gate reports once
  per commit because GitHub takes the worst conclusion across runs of one check name.
- **A release candidate verifies only the component it ships plus its workspace dependencies:** a flaky
  desktop test blocked web 0.12.0 (PR #429). _Rejected:_ whole-repo verification, scoping by changed files
  (the release PR diff is only the version bump), and making flaky tests non-blocking. _Reopen when:_ a
  shared-package regression ships in one component, or release-please groups components into one PR.
- **The candidate E2E runs at the Ready signal and again in the release workflow before signing:** a
  failure should cost a push, not a tag and an empty GitHub Release (desktop 0.8.0). _Rejected:_ adding
  E2E to `bun run verify`, running it on every PR, and moving it out of the release workflow. _Reopen
  when:_ the candidate E2E is flaky, a second platform ships, or the double run becomes the largest
  billing line.
- **The E2E job is a faithful copy of the release step, native rebuild included:** `electron-builder.yml`
  sets `npmRebuild: false`, so an unrebuilt app would test the unpatched `uiohook-napi`. It runs on macOS
  because the export test self-skips on Linux (no H.264 encoder). Playwright retries once on CI.
- **One workflow, one tag, a build job per OS, one publisher:** two jobs with `draft: true` create two
  drafts for one tag. _Rejected:_ copying the macOS job wholesale, a separate Windows workflow and tag,
  and hard-coding a signing vendor. _Reopen when:_ GitHub or `action-gh-release` makes multi-job drafts
  safe. A failed build job blocks the whole release; fix forward with a patch release, never delete tags.
- **No new release becomes Latest by itself** (`make-latest: false`, all components): the app's update link
  opens it, so a person promotes a desktop release. _Rejected:_ `prerelease` on the others, ignored from
  1.0.0. _Reopen when:_ the app stops using that link.
- **Windows and Linux have no E2E.** _Reopen when:_ Windows installs exceed 20% for a month, or a
  Windows-only regression ships twice.
- **Windows signing is a hook, not a vendor.** _Reopen when:_ a vendor is chosen and its signing is wired.
- (Not built) Consolidating the PR jobs into one conditional job.

## Gotchas

- Editing the PR body no longer re-verifies: `edited` is not a trigger, because a body-rewrite twin run
  once let an unverified PR read as passing. A retargeted stacked PR keeps its earlier result.
- release-please publishes first: a failed build leaves an empty Release; `draft` only acts on hand-pushed tags.
- `Release candidate verified` is the check the live `main release` ruleset requires. The workflow's real
  gate job is `Merge requirements`, and the job `legacy-gate` mirrors it under the old name; see
  [PR checks](/deployment/pr-checks/).
- A skipped macOS E2E is not an error when the change is docs-only. A failed build job blocks `publish`; re-run it from the Actions tab (other artifacts keep 3 days).
