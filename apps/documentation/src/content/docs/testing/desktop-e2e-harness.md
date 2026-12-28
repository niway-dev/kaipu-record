---
title: Desktop E2E harness
description: How Playwright drives the production build of the desktop app against a throwaway vault, what the suite guards, and where it runs in CI.
lastVerified: 2026-12-28
paths:
  - apps/kaipu-record/e2e
  - apps/kaipu-record/playwright.config.ts
---

## What it does

The harness launches the real production build of `kaipu-record` under Playwright and drives it like a
user: it clicks, seeks, exports, and reads the files the app writes. Every launch is isolated, so a run
never reads or changes the developer's own profile or recordings. The suite is the automatic check for
the flows a headless test can reach; the [flow testability map](/testing/) lists which flows those are.

## How it works

- **What runs.** `bun run test:e2e` (from `apps/kaipu-record`) checks that `.env` exists, builds the app,
  then runs `playwright test`. The specs are `e2e/*.e2e.ts`. The config runs one worker, because the app
  takes a fixed user-data folder per launch and parallel Electron launches are unreliable. It keeps a
  trace, screenshot and video only for failed tests.
- **Run through node, never through bun.** `package.json` calls `node node_modules/@playwright/test/cli.js`
  by path. Under bun, Playwright loads its runtime twice, every `test()` registers on an instance the
  runner never reads, and the run ends with "No tests found": a suite that tests nothing while looking
  like it ran. CI invokes it the same way.
- **Isolation.** `launchApp` in `e2e/helpers/launch.ts` creates two temp folders per launch: a throwaway
  `--user-data-dir` and a throwaway vault. It seeds the vault with the committed `e2e/fixtures/sample.mp4`
  (a 3-second recording with a sidecar and stable asset id) and `sample.png`, then writes `preferences.json`
  in the user-data folder pointing at that vault. The app therefore reads the test preferences and never
  the real profile or `~/Videos/Kaipu Record`. `settings.json` pins the locale to English so text
  assertions do not depend on the runner's OS language.
- **Launch switches.** Under `CI` the helper adds `--no-sandbox`, because headless runners lack the SUID
  sandbox helper. It sets `KAIPU_DISABLE_SCREEN_CAPTURE=1` by default so the app does not raise a macOS
  screen-capture prompt on every launch. Tests can override the seed, settings, environment and switches.
- **Helpers.** `launchApp` returns the app, the page, both temp paths and a `teardown` that bounds a hung
  quit and attaches evidence. `openEditor` dismisses the onboarding overlay, opens the seeded recording and
  waits for the editor route and its `<video>`. `e2e/helpers/ffprobe.ts` runs `ffprobe` and summarizes the
  first video and audio streams.
- **Retries.** `playwright.config.ts` sets one retry on CI and none locally. It is there because the suite
  twice died with "Target page, context or browser has been closed" on a different test each time, with
  the launch healthy. The config says to remove it once the cause is found.

## What it guards

Two regressions were each proven by running the test red against the bug, then green against the fix.

- **Playback and seek.** `playback.e2e.ts` fetches the `kaipu-media://` protocol with a `Range` header and
  asserts `206`, a `Content-Range` of the form `bytes 1000-N/total`, and `Accept-Ranges: bytes`. When the
  protocol answered `200` with the full body, Chromium treated that as a fatal resource error and the
  `<video>` wedged after a seek. A second test seeks on the timeline ruler, presses Play and asserts the
  clock advances. The cross-origin fetch in the first test also guards the export `corsEnabled` fix.
- **Export.** `export.e2e.ts` runs a real export, opens the new recording from the "Your export is ready"
  card, and checks the poster `.jpg` and the English "(edited)" title. Then it runs `ffprobe` on the output
  and asserts h264 video, aac audio, audio within 0.5 s of the video, and audio longer than the source
  length minus one second. If `ffprobe` is not on `PATH` that last step is skipped with a visible
  annotation, and the export still runs end to end.
- **Editor toolbar across viewports.** `screenshot-editor.e2e.ts` opens the screenshot editor once and
  checks the toolbar at 1440, 1180, 900 and 680 px as four `test.step`s in descending order (the
  below-floor resize clears the window minimum size permanently). The compact-toolbar breakpoint is
  separate from the 720 px window minimum width (`WINDOW_PRESETS.editorImage`): 1440 and 1180 expect
  one clean row with action labels and a readable title, while 900 (still above the floor) and 680
  (below it) expect the compact row, which keeps Save labelled, folds the tools into Draw and More,
  and drops the title input.

## Where it runs

- **Every desktop release candidate (and a manual dispatch) that changes more than documentation:** the macOS job `Desktop - E2E tests (macOS)`
  in `pr-checks.yml`. See [PR checks](/deployment/pr-checks/). It does not install `ffprobe`, so there
  the codec assertions skip and the export is proven end to end only.
- **Every desktop release:** the `Build, sign & notarize (macOS)` job in `release-desktop.yml` runs the suite
  against the build that gets signed, before signing. See [Release pipeline](/deployment/release-pipeline/).
  It also skips the codec assertions for the same reason.
- **On demand on Linux:** `ci-desktop.yml` runs the suite under `xvfb-run` with `ffmpeg` installed. The
  export test self-skips there (see below).
- **Locally:** the full suite runs on a dev machine, including the `ffprobe` assertions when it is installed.

## Decisions

- **Assert the protocol's `Range` response directly:** a fixture small enough to commit (about 77 KB)
  buffers whole on first load, so a real `<video>` seek stays in the buffer and never sends the
  `bytes=<offset>-` request that caused the wedge. Checking the response is deterministic. _Rejected:_
  watching the `<video>` seek, which cannot reproduce the bug with this fixture.
- **Gate the export test on the environment, not on a capability probe:** on headless Linux CI Chromium
  has no working WebCodecs H.264 encoder, and `VideoEncoder.isConfigSupported` still reports support, so the
  probe lies. The test skips when the platform is Linux and `CI` is set, a visible skip and never a silent
  pass. _Rejected:_ gating on `isConfigSupported`, which would run the export on a runner where it throws.
  _Reopen when:_ headless Linux Chromium gets a working H.264 encoder.
- **The export runs in full on macOS and dev machines:** macOS is the production platform and has a real
  encoder, so the macOS job and the release build cover the export path that Linux skips.

## Gotchas

- A green Linux run does not mean the export ran: that test is skipped there. The `Range` test keeps the
  `corsEnabled` and ranged-response fixes guarded on Linux.
- On the macOS CI job the export is proven only up to a navigable new recording, a poster and a title.
  Stream codecs and sync are asserted only where `ffprobe` exists.
- A fixture change shifts the seeded duration: `RECORDING_DURATION` in `launch.ts` must match it, because
  the audio-length assertion reads it.
- The design rationale and the first scope are in the [E2E harness design](/specs/2026-07-06-e2e-testing-harness-design/).
