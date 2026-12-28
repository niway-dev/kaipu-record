---
title: Analytics and feature flags
description: PostHog in the desktop app, per-platform flag defaults, Admin mode and dev pins, product events, privacy and error reporting.
lastVerified: 2026-12-28
paths:
  - apps/kaipu-record/src/shared/analytics.ts
  - apps/kaipu-record/src/renderer/src/features/analytics
  - apps/kaipu-record/src/main/services/analytics.service.ts
  - apps/kaipu-record/src/main/services/analytics-ipc.ts
  - apps/kaipu-record/src/main/flag-overrides.ts
  - apps/kaipu-record/src/main/flag-overrides-ipc.ts
  - apps/kaipu-record/src/main/admin-mode.ts
---

## What it does

The app reports crashes, errors and a few product events to PostHog when **Share usage and crash reports** is on, and uses feature flags to hold back unreleased features. It works the same with no key, offline or with sharing off: flags fall back to their code defaults.

## How it works

1. **Main window:** `analytics-client.ts` runs `posthog-js`, identified by the install's random `deviceId`, with `product` and `surface` properties on every event.
2. **Main process:** `analytics.service.ts` runs `posthog-node` for uncaught exceptions, rejections and main-side events.
3. **Secondary windows:** they run no SDK; `installCrashForwarder` sends their errors to main over IPC.
4. **Two switches:** the SDK initializes whenever a key exists so flags load; capture follows the sharing toggle. With it off, nothing is sent.
5. **Flag read:** `useFlag` resolves in this order: dev pin, the default when it is `true`, Admin mode, PostHog, the default.
6. **Errors:** `reportError(userMessage, error, { context, retry })` shows a toast in the app language with Retry and sends the technical error to PostHog. The two never mix. `ErrorBoundary` covers render crashes.

## Modes & flags

| Flag                      | Default              | Purpose                                       |
| ------------------------- | -------------------- | --------------------------------------------- |
| `native-cursor-capture`   | on everywhere        | Cursor-free capture with an editable cursor   |
| `capture-while-recording` | on macOS, off others | Screenshots during a take                     |
| `image-canvas`            | on macOS, off others | Image editor canvas                           |
| `image-inspect`           | on macOS, off others | Image editor Inspect mode                     |
| `image-text`              | on macOS, off others | Text recognition in the image editor          |
| `timeline-levels`         | on macOS, off others | Add from Library in the video editor captures |
| `zoom-filmstrip`          | on macOS, off others | Per-tile frames on a zoomed filmstrip         |
| `synced-workspaces`       | off                  | Labels for workspaces in synced folders       |
| `workspace-directory`     | off                  | Account directory of workspaces               |

- **Platform defaults:** `FLAG_PLATFORM_DEFAULTS` maps a flag to a boolean or `{ default, darwin?, win32?, linux? }`. A **release flag** is one whose default is `false` on the running OS.
- **Admin mode:** an account with the admin permission turns every release flag on. It is fixed at launch ("Restart to apply"), shown by a title-bar badge and tray line. See [Admin mode](/features/admin-mode/).
- **Dev pins:** unpackaged builds pin flags with `KAIPU_FLAG_OVERRIDES='{"image-canvas":true}'` or Settings → Developer. Pins never reach disk, win over everything, and packaged builds refuse them.

### Flags that main also reads

`workspace-directory` is reported to main by a window only after the flag resolves, so an unresolved window cannot switch another's `true` off. A reported `true` turns `false` when the flag stops resolving.

### Native cursor kill switch

There is none. The `native-cursor-capture` PostHog flag was deleted on 2026-11-12, and a `true` default never consults PostHog, so recreating it does nothing. Turning it off takes a build.

## Contracts

- Product events: `screenshot_captured`, `recording_started` (mode, platform, display count, area size bucket and ratio only), `editor_speed_changed`, `editor_opened`, `library-detail-missing`.
- Every event is scrubbed before sending: personal paths become `<user-path>` and `id`, `assetId` and `localId` are dropped.

## Decisions

- **Renderer-primary with a main sink.** The main window owns flags and identity; main catches what a renderer cannot. _Rejected:_ an SDK per window, which duplicates identity and init.
- **A `true` default never consults PostHog**, so an "owner devices only" flag answering `false` cannot undo a shipped feature. To ship without a release, roll the flag to 100%; after validating, flip the default per OS, and delete the PostHog flag once every OS has graduated. _Rejected:_ letting PostHog override a `true` default.
- **Owner testing goes through Admin mode**, not PostHog conditions on device ids. _Reopen when:_ a tester group other than admins is needed.
- **Sharing off still loads flags** (`opt_out_capturing_by_default`), so a targeted rule reaches the install without any event leaving it. _Rejected:_ not initializing the SDK.
- **Privacy: no session replay, autocapture or pageview capture.** A screen recorder must not record itself. Exception autocapture is on. _Rejected:_ replay for debugging.
- **The main process keeps its crash handlers even with sharing off**, which also stops an exit on an uncaught error.

## Gotchas

- A missing `VITE_POSTHOG_KEY` (renderer) or `MAIN_VITE_POSTHOG_KEY` (main) makes that side a silent no-op; main logs a warning.
- A disabled or missing PostHog flag returns `undefined`, so the code default applies.
- A toggle reaches every window at once, but some reads are once only: the recorder reads `native-cursor-capture` at take start, the screenshot editor latches `image-canvas` and `image-text` at open. `image-inspect` follows live.
- `shared/analytics.ts` must stay free of value imports from workspace packages, or the preload fails to load.
