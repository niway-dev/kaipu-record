---
title: Analytics and feature flags
description: PostHog in the desktop app, per-platform flag defaults, Admin mode and dev pins, product events, privacy and error reporting.
lastVerified: 2026-12-29
paths:
  - apps/kaipu-record/src/shared/analytics.ts
  - apps/kaipu-record/src/renderer/src/features/analytics
  - apps/kaipu-record/src/main/services/analytics.service.ts
  - apps/kaipu-record/src/main/services/analytics-ipc.ts
  - apps/kaipu-record/src/main/flag-overrides.ts
  - apps/kaipu-record/src/main/flag-overrides-ipc.ts
  - apps/kaipu-record/src/main/admin-mode.ts
  - apps/kaipu-record/src/main/ops-flags.ts
  - apps/kaipu-record/src/shared/ops-flags.ts
---

## What it does

The app reports crashes, errors and a few product events to PostHog when **Share usage and crash reports** is on, and uses feature flags to hold back unreleased features. It works the same with no key, offline or with sharing off: flags fall back to their code defaults.

## How it works

1. **Main window:** `analytics-client.ts` runs `posthog-js`, identified by the install's random `deviceId`, with `product` and `surface` properties on every event.
2. **Main process:** `analytics.service.ts` runs `posthog-node` for uncaught exceptions, rejections and main-side events.
3. **Secondary windows:** they run no SDK; `installCrashForwarder` sends their errors to main over IPC.
4. **Two switches:** the SDK initializes whenever a key exists so flags load; capture follows the sharing toggle. With it off, nothing is sent.
5. **Flag read:** `useFlag` resolves in this order: dev pin, the default when it is `true`, Admin mode, the ops panel, PostHog, the default.
6. **Ops panel:** at launch main reads the answer saved in `ops-flags.json`, in the active [server's folder](/features/server-profiles/), and passes the flags
   to every window as a launch argument, fixed for the session. Behind it, main asks `GET /api/v1/flags`,
   with the stored session when there is one, and saves the answer and the account id for the next launch.
   A failed answer, or `available: false`, leaves the saved one in force. Flags this build does not know
   are dropped.
7. **Errors:** `reportError(userMessage, error, { context, retry })` shows a toast in the app language with Retry and sends the technical error to PostHog. The two never mix. `ErrorBoundary` covers render crashes.

## Modes & flags

| Flag                      | Default                 | Purpose                                       |
| ------------------------- | ----------------------- | --------------------------------------------- |
| `native-cursor-capture`   | on everywhere           | Cursor-free capture with an editable cursor   |
| `capture-while-recording` | on macOS, off others    | Screenshots during a take                     |
| `image-canvas`            | on everywhere           | Image editor canvas                           |
| `image-inspect`           | on everywhere           | Image editor Inspect mode                     |
| `image-text`              | off on Linux, on others | Text recognition in the image editor          |
| `timeline-levels`         | on everywhere           | Add from Library in the video editor captures |
| `zoom-filmstrip`          | on everywhere           | Per-tile frames on a zoomed filmstrip         |
| `synced-workspaces`       | off                     | Labels for workspaces in synced folders       |
| `workspace-directory`     | off                     | Account directory of workspaces               |
| `cloud-uploads`           | off                     | Manual cloud uploads and the transfers panel  |
| `library-sweep`           | off                     | Sweep, the Library cleanup session            |

- **Platform defaults:** `FLAG_PLATFORM_DEFAULTS` maps a flag to a boolean or `{ default, darwin?, win32?, linux? }`. A **release flag** is one whose default is `false` on the running OS.
- **Admin mode:** an account with the admin permission turns every release flag on. It is fixed at launch ("Restart to apply"), shown by a title-bar badge and tray line. See [Admin mode](/features/admin-mode/).
- **Ops switches:** On and Off in the [ops panel](/features/ops-panel/) apply to everyone and win over
  PostHog. Targeted turns the flag on for the accounts in "Manage people"; for the rest it falls through
  to PostHog. One launch fetches a change and the next one applies it, so an app that was closed or
  already open needs two launches, and a new install starts with no ops decision. After an account
  change the running app keeps the flags it opened with, including an "on" meant only for that account.
- **Dev pins:** unpackaged builds pin flags with `KAIPU_FLAG_OVERRIDES='{"image-canvas":true}'` or Settings → Developer. Pins never reach disk, win over everything, and packaged builds refuse them.

### Flags that main also reads

`workspace-directory` is reported to main by a window only after the flag resolves, so an unresolved window cannot switch another's `true` off. A reported `true` turns `false` when the flag stops resolving.

`cloud-uploads` and `library-sweep` are reported by the main window with their current value, ops decision included.

### Native cursor kill switch

There is none. The `native-cursor-capture` PostHog flag was deleted on 2026-11-12, and a `true` default never consults PostHog, so recreating it does nothing. Turning it off takes a build.

## Contracts

- Product events: `screenshot_captured`, `recording_started` (mode, platform, display count, area size bucket and ratio only), `editor_speed_changed`, `editor_opened`, `library-detail-missing`.
- Every event is scrubbed before sending: personal paths become `<user-path>` and `id`, `assetId` and `localId` are dropped.

## Decisions

- **Renderer-primary with a main sink.** The main window owns flags and identity; main catches what a renderer cannot. _Rejected:_ an SDK per window, which duplicates identity and init.
- **A `true` default never consults PostHog**, so an "owner devices only" flag answering `false` cannot undo a shipped feature. To ship without a release, roll the flag to 100%; after validating, flip the default per OS, and delete the PostHog flag once every OS has graduated. _Rejected:_ letting PostHog override a `true` default.
- **Ops decides before PostHog and at launch only**, so every window and main agree for the session,
  like Admin mode, and it works signed out and offline. _Rejected:_ asking again while running, which
  could remove a feature mid-use; waiting for the API at launch, even briefly, which slows every start
  to save one restart after a change. _Reopen when:_ a switch must act on running apps.
- **Owner testing goes through Admin mode**, not PostHog conditions on device ids. _Reopen when:_ a tester group other than admins is needed.
- **Sharing off still loads flags** (`opt_out_capturing_by_default`), so a targeted rule reaches the install without any event leaving it. _Rejected:_ not initializing the SDK.
- **Privacy: no session replay, autocapture or pageview capture.** A screen recorder must not record itself. Exception autocapture is on. _Rejected:_ replay for debugging.
- **The main process keeps its crash handlers even with sharing off**, which also stops an exit on an uncaught error.
- **Events say which kind of server a run uses (`server_kind`), never which one:** main and the renderer replace a custom server's address, host and name before an event leaves. _Rejected:_ sending the address, which names the people who run it. _Reopen when:_ not applicable.

## Gotchas

- A missing `VITE_POSTHOG_KEY` (renderer) or `MAIN_VITE_POSTHOG_KEY` (main) makes that side a silent no-op; main logs a warning.
- An ops decision counts as resolved, so `workspace-directory` reaches main without PostHog.
- An "off" in ops does not beat Admin mode or a `true` default, and an install that stays offline keeps
  its last saved answer. An answer saved for another account keeps only its "off" decisions, because an
  "on" may have been that person's alone.
- A disabled or missing PostHog flag returns `undefined`, so the code default applies.
- A toggle reaches every window at once, but some reads are once only: the recorder reads `native-cursor-capture` at take start, the screenshot editor latches `image-canvas` and `image-text` at open. `image-inspect` follows live.
- `shared/analytics.ts` must stay free of value imports from workspace packages, or the preload fails to load.
