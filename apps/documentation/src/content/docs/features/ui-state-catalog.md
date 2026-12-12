---
title: UI state catalog
description: How one typed UI map and a run of the real Electron app on the Mac mini produce a published, per-version set of screenshots of every desktop screen, area and state.
lastVerified: 2026-12-11
paths:
  - apps/kaipu-record/ui-catalog
  - apps/kaipu-record/scripts/ui-catalog-remote.sh
  - apps/kaipu-record/e2e/helpers/launch.ts
  - apps/kaipu-record/src/shared/ui-map.ts
  - apps/kaipu-record/src/shared/flag-overrides.ts
  - apps/kaipu-record/src/main/flag-overrides.ts
  - apps/kaipu-record/src/renderer/src/lib/ui-area.ts
  - apps/kaipu-record/src/renderer/src/window-kind.ts
---

## What it does

On demand, and once per desktop release, the owner gets one screenshot per screen, area and UI state
of the desktop app, taken from the real built app and published to a private repository, one folder
per version, so two releases can be compared. Commands: [backlog page](/backlog/ui-state-catalog/);
recount step: [CI/CD pipelines](/deployment/ci-cd-pipelines/); design:
[spec](/specs/2026-11-04-ui-state-catalog-design/); writing a screen's catalog:
`apps/kaipu-record/ui-catalog/catalog/README.md`.

## How it works

1. `src/shared/ui-map.ts` is the inventory: screens (routes and floating-window kinds), their areas and each
   area's states. `ui-catalog/coverage.test.ts` fails when a route, window kind or area is missing from the
   map or the catalog.
2. A component marks each area's root with `uiArea("<screen>.<area>")`, which spreads `data-ui-area`. The
   run saves the full window and a crop of each area found by that attribute. A declared area found in no
   shot state of its screen fails the run, unless it is `notCapturable`.
3. `bun run ui-catalog:remote` checks the commit is on origin, then has the Mac mini check it out as a clean
   detached worktree (refusing if that worktree has local changes), install, build and compile
   `build-text-recognition.sh`.
4. The mini runs the catalog as a launchd job (`launchctl submit`, `ui-catalog/job.mjs`), because macOS
   grants Screen Recording to the job's own `node`, never to an SSH process. The job prints a
   `UI_CATALOG_EXIT=` sentinel and then idles, since launchd relaunches an exited job, and a `.started` file
   stops a second run. Output is copied to `.evidence/ui-catalog/<short sha>/`.
5. Playwright drives the built app through `launchApp` in `e2e/helpers/launch.ts`, shared with `verify/`. A
   profile (settings, vault, env, fixtures) is one launch for many states. The real-capture profile runs
   last because it leaves capture enabled; the others set `KAIPU_DISABLE_SCREEN_CAPTURE`, which empties the source list.
6. Gated areas are shot on both sides of each gate. Flags are forced with `KAIPU_FLAG_OVERRIDES`, read by
   main only when the app is not packaged, validated against `FLAG_NAMES` and logged at startup. Every
   window takes them as a launch argument (`window.electronAPI.flagOverrides`, read by `analytics-client.ts`
   before PostHog); a Developer-page toggle re-sends them by IPC (`flagOverridesGet`,
   `flagOverridesChanged`). The shell badge reads "local env · flags overridden"; the manifest records them.
7. `bun run ui-catalog:lint` scans against a deny-list and lists images that embed real screen content for a
   look by eye. `bun run ui-catalog:publish` lints, clones `niway-dev/kaipu-ui-catalog` to a temp directory,
   replaces only `versions/<version>/`, regenerates the root index (one row per version, newest first),
   removes legacy flat folders and commits `catalog: kaipu-record <version> <date> @ <short sha>`. It pushes
   only with `--push`; `ui-catalog:status` compares the catalog with the newest `desktop-v*` tag.

## Contracts

- **`ui-map.ts` holds literals only:** it imports `ROUTES` from `./routes` and types from `./analytics` and
  `./types/ipc`, and nothing from `@kaipu/*`, which the preload bundle externalizes (a black window);
  `ui-map.test.ts` pins it. _Reopen when:_ the preload rule lets `src/shared/` import workspace packages.
- **The `uiArea()` argument is a plain string literal**, so the coverage test can scan it.
- **The map is never read by app logic**, so it cannot change behaviour. `WINDOW_TARGETS` in `main.tsx` is a
  `Record<WindowKind, …>`: a kind without a render target does not compile.
- **A UI PR updates the map in the same PR:** screens, areas, states, `uiArea()` on each area root and a
  catalog state per area (the `CLAUDE.md` "Desktop UI map" rule).
- **`gatedBy` says a gate exists, not what it does:** a flag, setting, permission or the account.
- **Image rules:** area crops exclude the status bar. `unpublished` states (today
  `record/source-picker-windows`) are shot locally, never published.

## Decisions

- **The driver is the real built app under Playwright on the Mac mini, never the laptop:** a fake bridge is
  a second main, so its pictures show what the fake feeds the renderer, and a hung Electron on the laptop
  has cost a day. _Rejected:_ a browser harness (only a labelled fallback in the verify skill), Storybook
  (states written twice that drift), crawling (unnameable, runs that do not compare) and capturing by hand.
  _Reopen when:_ the mini stops being a logged-in runner, Playwright breaks Electron support for the pinned
  version, or a run exceeds about 20 minutes.
- **The host guard has no bypass flag:** `guard.ts` accepts only hosts in `runners.json` (Bonjour name too),
  else prints the `ssh` recipe and exits 2; a flag is what a tired person reaches for first.
- **A profile is one launch for many states; a change is a relaunch:** E2E spends 210 s of 234 s launching,
  so about 140 cold launches would take an hour.
- **No macOS runner in GitHub Actions, no pixel assertions:** a hosted runner has no GUI session (no TCC
  grants) and other fonts and scale. Out of scope: Windows, Linux, light theme, Spanish, video.
- **Native macOS UI is `notCapturable`, never faked:** the screenshot selector, permission dialogs, file
  pickers, tray menu and traffic lights are drawn by macOS. A real-capture state is shot for real or marked
  `notCapturable` with a reason, also at runtime when a permission is missing.
- **Time text is not masked:** fixtures are seeded relative to the run start; remaining diffs are listed as
  known-variable in the manifest.
- **Images go to a separate private repository, an explicit exception to the hub rule that captures stay
  git-ignored:** the history is the value, and about 300 files (20-30 MB) per run would be paid by every
  clone of a public repository. _Rejected:_ the monorepo, an orphan branch (the default clone still fetches
  it), Argos or another cloud service, local only, Git LFS, release assets or a wiki. _Reopen when:_ clone
  cost wants a service rather than a history reset, a tool needs stable per-release URLs, or the hub adopts
  a different pattern.
- **One folder per version under a root index (owner decision):** about 26 MB per release, old versions can
  be pruned by rewriting history, and the monorepo links the repository, never an image.
- **Publishing is a separate owner-machine step, `--push` required:** the owner reviews the lint list first.
  Fixtures stay neutral because private is not secret.
- **Every image keeps the real status-bar version:** the owner chose it, accepting that shell images differ.
- **The inventory is typed code the app compiles against:** `UI_MAP` is `as const` with derived `ScreenId`,
  `AreaId`, `StateId` and no enums, so an undeclared item is a compile error or a failing test. _Rejected:_
  a catalog-only list (nothing in the app references it), a source scan (cannot carry states or gates) and
  `data-testid` as area id (untyped, a different job; both coexist). _Reopen when:_ the map outgrows one
  file (several hundred areas) or a second consumer needs more than ids.
- **Areas are located by `data-ui-area`, never by text or role:** copy changes and translation break those.
  The attribute is inert in production, never used for styling.
- **Flags are forced with `KAIPU_FLAG_OVERRIDES`:** visible in a log line. _Rejected:_ seeding PostHog local
  storage (SDK cache format, a race with its bootstrap, separate storage per floating window).

## Gotchas

- The commit must be on origin before `ui-catalog:remote`, or the wrapper refuses.
- The catalog code does not refuse a dirty tree: the manifest records it and the README prints "(uncommitted
  changes)". The wrapper shoots a clean detached SHA.
- `github-csdev`, the SSH alias in `DEFAULT_REMOTE`, is machine-specific. `--remote` overrides it, but
  publish accepts only `niway-dev/kaipu-ui-catalog` (or a bare local repository).
- Publish refuses a folder whose name does not match its manifest SHA, and a run not ahead of the catalog's;
  `--force` skips the second check.
- `KAIPU_FLAG_OVERRIDES` left set in a dev shell pins flags quietly; only the startup log and badge say so.
- On a route rename the first type error lands in `ui-map.ts`, then in each catalog state naming it.
- An Electron bump can change the binary path and silently revoke the Screen Recording grant; the recording
  states then report `notCapturable`.
