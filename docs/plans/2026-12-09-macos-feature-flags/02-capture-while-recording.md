# 02 — Harden and enable `capture-while-recording` on macOS

Priority `P0` · Depends on `01` (`feat/per-os-flag-defaults`) · Branch `feat/enable-capture-while-recording-macos`

## Problem

`capture-while-recording` (`NIW2-688`) captures the active recording target directly via macOS
`screencapture` without opening a selection overlay, showing a content-protected toast
(`presentation: "taken"`). Seven runtime bugs remain before turning it on by default on macOS
(startup race B6 is fixed in Issue `01`, and `screenshot-capture.ts:333` already cancels when
`rect` is `null` on window takes):

- **B1:** Clicking the thumbnail or `Saved` pill on a `"taken"` toast emits `edit` / `reveal`,
  opening the unprotected main window or Finder into the active recording.
- **B2:** `CaptureToastWindow` uses `"floating"` (level 3), sitting behind `RecordingShadeWindow`
  (`"screen-saver", -1`, level 999) during area recordings.
- **B3 (Multi-display toast placement):** For `window:` takes, `recording-hub.ts:1251` hardcodes
  `screen.getAllDisplays()[0]`, placing the toast on display 0 even when recording a window on a
  secondary display.
- **B4:** Triggering `⌘⇧1` during the Record-page countdown (`pending`) hides `mainWindow` and
  never restores it on `ending = "quiet"`, flickers the camera bubble, and releases global `Esc`.
- **B5:** Triggering `⌘⇧1` during `"finalizing"` (`Saving…`) routes to the hidden main renderer,
  which shows a toast inside the hidden window (silent drop).
- **B7:** Burst captures during a take defer `beforeCapture()` to `overlay.hideAll()`, which direct
  take capture never calls, running `beforeCapture()` after `screencapture`.
- **B8:** `useScreenshotCapture` checks `useFlag("capture-while-recording")` without checking
  `platform === "darwin"`, so on Windows/Linux with the flag forced `true`, countdown captures are
  silently swallowed by main returning `cancelled`.

Verified on `a67ac9fd9`:

- `apps/kaipu-record/src/renderer/src/features/screenshots/toast/capture-toast.tsx:92-136` and `capture-toast.module.css:70-100,162-227`: renders clickable `Edit` thumbnail and `reveal` pill even when `taken === true`.
- `apps/kaipu-record/src/main/screenshots/capture-toast-window.ts:36,52-85,233-256,369,447-459`: `setAlwaysOnTop(true, "floating")`; `act("edit")` / `act("reveal")` have no active-take guard; `CaptureToastAppDeps` at `:447-459`.
- `apps/kaipu-record/src/main/recording/recording-shade-window.ts:365`: `setAlwaysOnTop(true, "screen-saver", -1)`.
- `apps/kaipu-record/src/main/recording/recording-hub.ts:73-81,1245-1289`: `screenshotTarget()` hardcodes `screen.getAllDisplays()[0]` at `:1251`; `hideCameraBubbleForCapture()` sets `cameraBubbleHiddenForCapture = true` at `:1281` before `if (activity.active) return` at `:1282`.
- `apps/kaipu-record/src/main/index.ts:703-727,855-897,1179-1193,1217-1224` and `src/main/screenshots/screenshot-ipc.ts:184-208,266-278`: `allowDuringTake` and `duringTakeCapture()` allow `pending` and `finalizing`; `openSavedScreenshot` / `openQuietCapture` have no active-take guard.
- `apps/kaipu-record/src/main/screenshots/capture-handler.ts:251-285`: defers `beforeCapture` into `overlay.hideAll()` when `after !== null`.
- `apps/kaipu-record/src/renderer/src/features/screenshots/use-screenshot-capture.ts:17,28`: checks `useFlag("capture-while-recording")` without `platform === "darwin"`, and allows `counting`/`starting` (`status !== "finalizing"`).

## Scope

In scope:

- Fixing B1, B2, B3 (display selection), B4, B5, B7, B8 and the redundant
  `cameraBubbleHiddenForCapture` flag write.
- Setting `"capture-while-recording": { default: false, darwin: true }` in `src/shared/analytics.ts`.
- Updating `analytics-and-flags.mdx` and `backlog/capture-while-recording.md`.

Out of scope:

- Modifying `screenshot-capture.ts:320-338` (already returns `{ kind: "cancelled" }` when `rect` is `null` at `:333`, while keeping `-R` fallback for non-null overlay rects tested by `screenshot-capture.test.ts:441-475`).
- Enabling `capture-while-recording` on Windows or Linux (`default: false`, main stays `darwin`-only).

## Design

Files to touch:

| Action | Path                                                                                                                                                                                                                                                                                                                                                       | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Modify | `apps/kaipu-record/src/shared/analytics.ts`                                                                                                                                                                                                                                                                                                                | Set `"capture-while-recording": { default: false, darwin: true }`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Modify | `apps/kaipu-record/src/renderer/src/features/screenshots/toast/capture-toast.tsx:92-136`, `capture-toast.module.css:70-100,162-227`                                                                                                                                                                                                                        | When `taken` (`payload.presentation === "taken"`), set `data-taken="true"` on `.card`, render the thumbnail inside a non-interactive `<div>` (no `<button>`, no `api.action("edit")`, no `<span className={styles.edit}>`), render the `Saved` pill as a non-clickable `<span>` with `data-static="true"` (no `<FolderOpen data-hover="">`, no `api.action("reveal")`), and scope `.image`, `.card:hover .image::after`, `.card:hover .pill[data-static="true"]`, `.card:hover .pill[data-static="true"] [data-rest]`, and `.card:hover .pill[data-static="true"] [data-hover]` so a `"taken"` card shows no edit/reveal hover affordance while keeping retry `Save` / `Copy` pills interactive; keep the dismiss button unchanged. |
| Modify | `apps/kaipu-record/src/main/screenshots/capture-toast-window.ts:36,52-85,233-256,369,383-390,447-459`                                                                                                                                                                                                                                                      | Widen `ToastWindow.setAlwaysOnTop` level union to `"floating" \| "screen-saver"`. Add `isRecordingActive?: () => boolean` to both `CaptureToastDeps` (`:52-85`) and `CaptureToastAppDeps` (`:447-459`), and return early in `act()` for `"edit"` and `"reveal"` when `this.deps.isRecordingActive?.()` is `true`. In `present()`, when `this.deps.platform === "darwin"`, call `window.setAlwaysOnTop(true, this.payload.presentation === "taken" ? "screen-saver" : "floating")`.                                                                                                                                                                                                                                                  |
| Modify | `apps/kaipu-record/src/main/recording/recording-hub.ts:73-81,1245-1289`                                                                                                                                                                                                                                                                                    | (a) Add `isFinalizing(): boolean` (`activity.active && activity.status === "saving"`) on `RecordingHubHandle`; (b) in `screenshotTarget()` for `window:`, resolve `display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()) ?? screen.getAllDisplays()[0]`; (c) in `hideCameraBubbleForCapture()`, check `if (activity.active \|\| pending) return;` **before** setting `cameraBubbleHiddenForCapture = true`.                                                                                                                                                                                                                                                                                                        |
| Modify | `apps/kaipu-record/src/main/index.ts:703-727,855-897,1179-1193,1217-1224`, `src/main/screenshots/screenshot-ipc.ts:184-208,266-278`                                                                                                                                                                                                                        | (a) Define module-scoped `const allowDuringTake = (): boolean => captureWhileRecordingEnabled() && hub?.isActive() === true && !hub?.isFinalizing();` in `main/index.ts` and pass it to `routeCaptureRequest` (`:706`) and as optional `allowDuringTake = captureWhileRecordingEnabled` to `registerScreenshotHandlers` (used by both `duringTakeCapture()` at `screenshot-ipc.ts:184-186` and `screenshot-ipc.ts:273`) (B4 + B5); (b) wire `isRecordingActive: () => (hub?.isActive() \|\| hub?.isPending()) ?? false` into `createCaptureToastWindow`; (c) guard `openSavedScreenshot` (both before and inside `.then(...)`) and `openQuietCapture` with `if (hub?.isActive() \|\| hub?.isPending()) return;` (B1).               |
| Modify | `apps/kaipu-record/src/main/screenshots/capture-handler.ts:251-285`                                                                                                                                                                                                                                                                                        | When `duringTake` is `true`, `recordingTarget` is truthy (non-null/non-undefined), and `after !== null`, `await hide()` immediately before calling `provider.capture(...)` (`hooksReady` memoizes `hide()`, so line `:284` is a safe no-op and `beforeCapture()` runs before `screencapture`) (B7).                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Modify | `apps/kaipu-record/src/renderer/src/features/screenshots/use-screenshot-capture.ts:17,28`                                                                                                                                                                                                                                                                  | Call `const captureDuringTakeFlag = useFlag("capture-while-recording");` unconditionally (obeying `react-hooks/rules-of-hooks`), compute `const duringTake = window.electronAPI.platform === "darwin" && captureDuringTakeFlag;` (B8), and change line `28` to `if (status !== "idle" && !(duringTake && (status === "recording" \|\| status === "paused")))` (B4).                                                                                                                                                                                                                                                                                                                                                                 |
| Modify | `apps/kaipu-record/src/main/recording/recording-hub.test.ts:100-106`, `src/renderer/src/features/screenshots/toast/capture-toast.test.tsx`, `src/main/screenshots/capture-toast-window.test.ts`, `src/main/screenshots/capture-handler.test.ts`, `src/renderer/src/features/screenshots/use-screenshot-capture.test.ts:73`, `src/shared/analytics.test.ts` | Update `recording-hub.test.ts:100-106` `screen` mock to make `getCursorScreenPoint: vi.fn(() => ({ x: 0, y: 0 }))` and add `getDisplayNearestPoint: vi.fn((pt) => mockState.displays.find((d) => pt.x >= d.bounds.x && pt.x < d.bounds.x + d.bounds.width) ?? mockState.displays[0])`; update `use-screenshot-capture.test.ts:73` so `"counting"` and `"starting"` show the busy toast instead of calling `captureScreenshot`; add regression tests for B1–B5, B7, B8 and macOS default `true` / non-macOS `false`.                                                                                                                                                                                                                 |
| Modify | `apps/documentation/src/content/docs/desktop/analytics-and-flags.mdx`, `apps/documentation/src/content/docs/backlog/capture-while-recording.md`                                                                                                                                                                                                            | Update `capture-while-recording` row in `analytics-and-flags.mdx` to `macOS: on / Win & Linux: off`, and note active/paused-only scope (countdown and finalizing notify busy) in `backlog/capture-while-recording.md`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

Contract:

```ts
// RecordingHubHandle addition (recording-hub.ts)
isFinalizing(): boolean; // activity.active && activity.status === "saving"

// Renderer busy-take rule (use-screenshot-capture.ts:17-31) — hook called unconditionally
const captureDuringTakeFlag = useFlag("capture-while-recording");
const duringTake = window.electronAPI.platform === "darwin" && captureDuringTakeFlag;
if (status !== "idle" && !(duringTake && (status === "recording" || status === "paused"))) {
  showToast({ message: t("captureWhileRecording") });
  return;
}
```

Reuse:

- `apps/kaipu-record/src/main/screenshots/capture-request.ts` (`routeCaptureRequest`) — routes `pending` and `finalizing` to `notifyBusy()`.
- `apps/kaipu-record/src/main/recording/control-bar-window.ts:99` (`setAlwaysOnTop(true, "screen-saver")`).

| Edge case                                                               | Expected behavior                                                                                               |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Click thumbnail or `Saved` pill on `"taken"` toast while recording      | No-op in UI and main; main window stays hidden and Finder is not opened                                         |
| `openSavedScreenshot` resolves asynchronously after a new take started  | Re-checks `hub?.isActive() \|\| hub?.isPending()` inside `.then(...)` and returns early                         |
| Toast shown during area take vs normal capture on `darwin`              | `"screen-saver"` level during `"taken"` (above shade); `"floating"` otherwise (tested via `this.deps.platform`) |
| `⌘⇧1` during 3-2-1 countdown (`pending`) or `Saving…` (`finalizing`)    | `routeCaptureRequest` calls `notifyBusy()`; `mainWindow` is not hidden                                          |
| `⌘⇧1` while recording is paused                                         | `hub.isActive()` is `true` and `hub.isFinalizing()` is `false` → direct capture succeeds                        |
| Two `⌘⇧1` presses 150 ms apart during take (`recordingTarget !== null`) | `await hide()` runs `beforeCapture()` once before `provider.capture()` (no double run at `:284`)                |
| Windows/Linux with Admin mode ON during countdown or recording          | `duringTake` is `false` (`platform !== "darwin"`); shows standard refusal toast                                 |

Decisions: disallowing capture during `pending` (countdown) is listed in `00-overview.md` with
default = disallow, updating `use-screenshot-capture.test.ts:73` accordingly.

## Acceptance criteria

- [ ] **AC1** (mechanical) `flagDefault("capture-while-recording", "darwin")` is `true`, and `false` on `"win32"` and `"linux"` — test `"capture-while-recording defaults true only on darwin"` in `apps/kaipu-record/src/shared/analytics.test.ts`.
- [ ] **AC2** (judgment) `"taken"` toast renders thumbnail/Saved as non-interactive (no `edit`/`reveal` actions or hover affordances), and `CaptureToastWindow` blocks `edit`/`reveal` while `isRecordingActive()` is `true` and sets `"screen-saver"` when `deps.platform === "darwin"` — tests `"does not emit edit or reveal actions when presentation is taken"` in `capture-toast.test.tsx` and `"blocks edit and raises level to screen-saver during taken presentation"` in `capture-toast-window.test.ts`.
- [ ] **AC3** (judgment) `RecordingHubHandle.isFinalizing()` returns `true` only while `activity.active && activity.status === "saving"`, `screenshotTarget()` uses `getDisplayNearestPoint` for `window:` sources, and `hideCameraBubbleForCapture()` does not set hidden state while active/pending — test `"isFinalizing tracks saving status and screenshotTarget uses cursor display for windows"` in `apps/kaipu-record/src/main/recording/recording-hub.test.ts`.
- [ ] **AC4** (judgment) Burst `duringTake` captures execute `beforeCapture()` once before `provider.capture()` — test `"runs beforeCapture once before capture on burst during-take shots"` in `apps/kaipu-record/src/main/screenshots/capture-handler.test.ts`.
- [ ] **AC5** (judgment) `useScreenshotCapture` allows during-take capture only on `darwin` during `"recording"` / `"paused"`, refusing `"counting"`, `"starting"`, `"finalizing"`, and non-`darwin` with the busy toast — test `"refuses countdown and non-darwin captures with toast even when flag is true"` in `apps/kaipu-record/src/renderer/src/features/screenshots/use-screenshot-capture.test.ts`.
- [ ] **AC6** (judgment) `analytics-and-flags.mdx` (`macOS: on / Win & Linux: off`) and `backlog/capture-while-recording.md` are updated, and `TURBO_DAEMON=false bun run verify:local` exits `0`.

## Verification

```sh
bun run --cwd apps/kaipu-record test -- \
  src/shared/analytics.test.ts \
  src/main/screenshots/capture-toast-window.test.ts \
  src/main/screenshots/screenshot-capture.test.ts \
  src/main/screenshots/capture-handler.test.ts \
  src/main/screenshots/capture-request.test.ts \
  src/main/screenshots/capture-while-recording.test.ts \
  src/main/recording/recording-hub.test.ts \
  src/renderer/src/features/screenshots/toast/capture-toast.test.tsx \
  src/renderer/src/features/screenshots/use-screenshot-capture.test.ts
TURBO_DAEMON=false bun run verify:local
```

Before the fix, `capture-toast-window.test.ts` fails because `setAlwaysOnTop` receives `"floating"` and `act("edit")` invokes `openSaved` during an active take, `capture-toast.test.tsx` fails because clicking thumbnail/Saved emits `"edit"`/`"reveal"`, and `use-screenshot-capture.test.ts` fails because `"win32"` and `"counting"` call `captureScreenshot` instead of `showToast`; after the fix, every command exits `0`.

## Stop and escalate if

- `apps/kaipu-record/ui-catalog/coverage.test.ts` fails on any `side: "off"` state for `capture-while-recording` — add an explicit `{ "capture-while-recording": false }` profile pin before continuing.
- `CaptureToastWindow` at `"screen-saver"` conflicts with `ControlBarWindow` z-order during macOS manual check (both sit at `"screen-saver"`, relative level `0`; shade is `-1`).
