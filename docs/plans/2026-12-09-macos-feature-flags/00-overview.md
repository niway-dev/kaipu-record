# Execution plan — macOS feature flags rollout

Base commit `666a210b4` on `main` (rebased cleanly from audited `a67ac9fd9`). Plan branch `plan/macos-feature-flags`; it never merges.

Design: Gemini 4 Neon, 2026-12-09. Outcomes: [outcomes.md](./outcomes.md).

## Problems

Six desktop release flags remain `false` by default in `apps/kaipu-record/src/shared/analytics.ts:29-52`:
`capture-while-recording`, `image-canvas`, `image-inspect`, `image-text`, `timeline-levels`, and
`zoom-filmstrip`. (`transcription` was already graduated and removed in PR #754 / #745.) All six
have been owner-tested in macOS production, whereas Windows and Linux have not been tested yet and
must keep the exact same flags defaulting to `false`.

Enabling them on macOS without breaking production or Windows/Linux exposes two classes of verified
defects on `a67ac9fd9`:

1. **Per-OS flag architecture defects (4 findings):**
   - `analytics-client.ts:221-233` (`flagState`) evaluates PostHog before `fallback`. Five of the
     six flags remain enabled in PostHog for _"owner devices only"_ (`analytics-and-flags.mdx:57-61`),
     so `posthog.isFeatureEnabled(name)` returns `false` for every other user and overrides a `true`
     default. Relying on a PostHog `$os` person-property condition is unsafe because opted-out users
     have no person profile (`opt_out_capturing_by_default`, `analytics-client.ts:88`).
   - `analytics.ts:59-61` (`RELEASE_FLAGS`) is a static module-level array; Admin mode must elevate
     only flags whose default is `false` on the running OS.
   - `capture-while-recording.ts:11` (`let reported = false`) and `text-recognition-service.ts:49-69`
     (`warmUp.enabled = false`) default to `false` in main until `AppRoot` mounts and reports via
     IPC, creating a cold-start race and failing to restore state when a dev pin is cleared.
   - `src/renderer/src/test/setup.ts:109` stubs `platform: "darwin"`, and `ui-catalog` runs on macOS
     with `side: "off"` states under `profile: "default"` (`editor-image.ts:258-260`,
     `editor-video.ts:341,1069,1095`), which silently flip to the `on` side unless pinned `false`.

2. **Feature logic bugs found by code audit across all six flags (35 confirmed bugs):**
   - `capture-while-recording` (`02`): 7 bugs (toast Edit/Reveal opens main window / Finder into
     the recording, toast sits behind `RecordingShadeWindow`, window-take toast hardcoded to display
     0, countdown hides main window, finalizing drops hotkey silently, burst ordering, non-darwin
     Admin countdown silence; note `screenshot-capture.ts:333` already cancels when `rect` is null).
   - `image-canvas` (`03`): 8 bugs + 2 latent risks (window close drops edits, cold-start latch
     wipes `.canvas.json`, keyboard Export skips `finishCrop`, `persist()` revision race, stale
     `exportSceneKey`, `renameSaved` switch race, square redaction corners over rounded base,
     drifting locked redactions).
   - `image-inspect` (`04`): 4 bugs (reads hidden base pixels under overlapping added images /
     unlocked redactions, Colors/Ruler/Loupe ignore `exportFrame`/`scene.crop`, `LocateOverlay`
     clipped on cropped base, Ruler `pin()` reads stale rAF run).
   - `image-text` (`05`): 6 bugs (locked blurs strip innocent words when base moves, `Cmd+A` copies
     cropped-out text, >512-char token fails whole-image OCR, unbounded/orphaned OCR child
     processes, Redact click retries unavailable, `TextShimmer` ignores `basePlacement`/`baseCrop`).
   - `timeline-levels` (`06`): 6 bugs (last joined webcam slide-back killed, wrong `faceDropped` on
     joins, one corrupt PNG wipes whole edit session, frame capture title uses `1h00m05s` axis
     offset, undo-join leaves opened `<video>` muted, bitmap leak on MP4 cancel).
   - `zoom-filmstrip` (`07`): 6 bugs (infinite worker re-request loop on `no-frame` tiles / 20× 30
     fps / VFR stills, webcam `covered` race + `Infinity` lockout + `touch()` cancel storm,
     negative-timestamp thrash for `startOffsetMs > 0`, late frames minting URLs during playback /
     export, stuck revoked URL on `Image.decode()` failure, 4-open file ping-pong / no hang
     watchdog / 404 retry stall).

What already works and must not regress: `window.electronAPI.platform` synchronous preload exposure
(`preload/index.ts:140`), `native-cursor-capture` (`true` everywhere), classic non-canvas image
editor and 24-frame filmstrip when flags are `false`, destructive redaction baking across all
image export paths, Z-order parity across video preview/MP4/GIF, and `timeline-levels-isolation.test.ts`.

## Objective

Introduce a clean per-OS flag default layer (`FLAG_PLATFORM_DEFAULTS`) so each of the six validated
features is enabled by default on macOS (`darwin: true`) while Windows and Linux keep the exact same
flags at `false`, and harden every feature by fixing all 35 confirmed logical bugs one PR at a time.

## Shared invariants

- `FLAG_NAMES` in `apps/kaipu-record/src/shared/analytics.ts` keeps all 6 flag names unchanged so
  Windows and Linux retain PostHog, Admin mode, and Developer-page control.
- **Option A (OS-graduated isolation):** when `flagDefault(name, platform) === true`, `flagState()`
  returns `{ value: true, source: "default" }` without letting PostHog turn it off (dev overrides
  in unpackaged builds still win). Unreleased OSes (`flagDefault === false`) still evaluate
  `override → admin → posthog → default`.
- Main and renderer derive platform defaults from the same pure helpers (`flagDefault`,
  `releaseFlagsFor`, `isReleaseFlag`) in `apps/kaipu-record/src/shared/analytics.ts`.
- Legacy non-canvas (`image-canvas: false`) and 24-frame filmstrip (`zoom-filmstrip: false`) code
  paths stay intact until Windows and Linux also graduate.
- `apps/kaipu-record/src/renderer/src/features/video-editor/export/` imports no flag hooks and
  contains no `"timeline-levels"` string references (`timeline-levels-isolation.test.ts`).
- Every `ui-catalog` state declaring `{ flag, side: "off" }` for a flag with `darwin: true` uses a
  profile that explicitly pins `{ [flag]: false }`.

## Decisions for the owner

| Issue | Decision                                                            | Default                                                                                                                                                                                                            | Alternative                                                                                                                  |
| ----- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| 01    | PostHog interaction for OS-graduated flags (`flagDefault === true`) | **Option A (confirmed by owner):** `flagState()` skips PostHog when `flagDefault(name, platform) === true` (dev overrides still win) and the 5 legacy _"owner devices only"_ flags are deleted/disabled in PostHog | Keep PostHog above `true` default as a remote kill-switch (breaks macOS whenever a Win/Linux rollout uses the same flag key) |
| 02    | `capture-while-recording` during countdown (`pending`, B4)          | Disallow during `pending` (countdown/acquiring) and `finalizing`; allow only during `active && !isFinalizing()` (recording or paused)                                                                              | Allow during countdown with special-case hooks to avoid hiding `mainWindow` and dropping `Esc`                               |
| 04    | Overlapping added images & unlocked redactions in Inspect (I1)      | Treat pointer over an overlapping added image or unlocked same-session redaction as occluded (`EmptyHud`) instead of reading hidden base pixels underneath                                                         | Build a full multi-layer composited pixel buffer in Inspect (deferred follow-up)                                             |

The default applies unless the owner vetoes it in a PR comment.

## Issue index

| ID  | Issue                                                                                   | Priority | Depends on |
| --- | --------------------------------------------------------------------------------------- | -------- | ---------- |
| 01  | [Per-OS feature flag defaults](./01-per-os-flag-defaults.md)                            | P0       | None       |
| 02  | [Harden and enable `capture-while-recording` on macOS](./02-capture-while-recording.md) | P0       | 01         |
| 03  | [Harden and enable `image-canvas` on macOS](./03-image-canvas.md)                       | P0       | 02         |
| 04  | [Harden and enable `image-inspect` on macOS](./04-image-inspect.md)                     | P0       | 03         |
| 05  | [Harden and enable `image-text` on macOS](./05-image-text.md)                           | P0       | 04         |
| 06  | [Harden and enable `timeline-levels` on macOS](./06-timeline-levels.md)                 | P0       | 05         |
| 07  | [Harden and enable `zoom-filmstrip` on macOS](./07-zoom-filmstrip.md)                   | P0       | 06         |

Index order is build order: the issues form one chain, and "Depends on" is the previous issue unless
stated.

## Deferred

- **Retiring `native-cursor-capture`:** already `true` on all OSes (PostHog flag deleted
  `2026-11-12`); out of scope for the six macOS rollout flags.
- **Full multi-layer composited Inspect buffer:** reading live colors off added `ImageAnnotation`s
  and drawn vector annotations (Issue `04` prevents leaking hidden base pixels under them; full
  composited sampling is a separate feature).
- **OCR on secondary added images (`ImageAnnotation`):** `image-text` recognizes `BASE_ASSET_ID`
  only; cache schema already supports multiple `assetId`s if added later.
- **Joined-recording audio waveforms & `ExportSheet` joined-audio size estimate:** `useAudioPeaks`
  and `ExportSheet`'s `hasAudio` check only the opened recording (`video-editor-page.tsx:984,3144`);
  non-blocking UX polish, deferred.
- **Cross-platform synced-vault layer preservation when edited on Win/Linux (`image-canvas: false`):**
  Issue `03` protects against accidental cold-start latch wipes, while full cross-OS synced canvas
  conflict UX belongs with Windows/Linux graduation of `image-canvas`.
- **Latent `React.memo` / `sceneRef` polish (`annotation-layer.tsx:1243-1277` `justAddedId` in
  `sameLayerProps`, `use-editor-scene.ts:104-122` sync `sceneRef` on `undo`/`redo`):** currently
  masked and unrelated to macOS flag enablement; deferred to a dedicated editor cleanup.
- **Removing legacy classic-editor and 24-frame filmstrip branches:** cannot be deleted until
  Windows and Linux also graduate off the flags.
- **Manual PostHog cleanup (outside git):** delete or disable the 5 legacy _"owner devices only"_
  flags in PostHog (`capture-while-recording`, `image-canvas`, `image-inspect`, `image-text`,
  `timeline-levels`) once PR `01` lands.
