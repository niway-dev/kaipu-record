# 06 — Harden and enable `timeline-levels` on macOS

Priority `P0` · Depends on `05` (`feat/enable-image-text-macos`) · Branch `feat/enable-timeline-levels-macos`

## Problem

`timeline-levels` (`NIW2-770`, ADR 0057 / ADR 0058) enables **Add from Library…** in the video
editor (appending recordings to the Clips sequence and adding floating images/slides on levels over
Clips). Six confirmed logical bugs remain before enabling it by default on macOS:

- **L1 (Joined webcam slide-return killed):** `video-editor-page.tsx` computes `axisEnd`, yet passes
  `source.durationSeconds` (opened recording only) to MP4 export, GIF export, still capture,
  `WebcamLayer`, and `WebcamMarks`. Because joined recordings start at `offset >= 3600`,
  `webcamStateAt` computes `gap = endSeconds - ended.end <= 0` and kills the last slide-back
  animation everywhere.
- **L2 (`faceDropped` miscomputed on joins):** `export-runner.ts:521` checks only
  `plan.webcam !== null && webcam === null`, causing both a false positive (opened has no webcam,
  joined has webcam → valid export loses its reuse fingerprint) and a false negative (opened has
  webcam, joined webcam fails to fetch → broken export stamped as reusable).
- **L3 (Corrupt slide/floating PNG wipes entire edit session + unmount URL leak):** `restoreAsset`
  throws uncaught out of the load loop, triggering the outer `catch` that resets the entire scene
  to `initialScene` with no toast; if the effect unmounts while `restoreAsset` is pending, the
  created object URL leaks.
- **L4 (Wrong frame-capture title on joined clip):** `titleSeconds` reads `frame.sourceSeconds`
  (axis time `3605 s`) instead of `saved.localSeconds` (`5 s`), titling the shot `1h00m05s`.
- **L5 (`MediaSwitch` leaves opened `<video>` muted on undo-join):** `attach(key, null)` deletes
  `key` from `this.elements` _before_ calling `fallBack()`, and `fallBack()` never restores
  `opened.muted = wasMuted`.
- **L6 (`ImageBitmap` leak on MP4 cancel / partial `Promise.all` failure):** Cancel paths in
  `export-runner.ts:532-578` omit closing `overlays` and `slides` bitmaps (and all three arrays on
  cancel during `recordingCreate` or partial `createImageBitmap` rejection).

Verified on `a67ac9fd9`:

- `apps/kaipu-record/src/renderer/src/pages/video-editor/video-editor-page.tsx:528-573` (session restore loop + outer `catch`), `:676` (`axisEnd`), `:1336,1398-1410` (`startVideoExport`), `:1458,1473-1483` (`gifJobArgs`), `:1605,1614-1626,1653-1668` (`handleCaptureFrame`), `:2649` (`WebcamLayer`), `:2751` (`WebcamMarks`).
- `apps/kaipu-record/src/renderer/src/features/video-editor/slide-assets.ts:19-33,79-93` (`SlideAssetStore` has `dispose()` only, no single-asset `revokeAsset`).
- `apps/kaipu-record/src/renderer/src/features/video-editor/webcam/webcam-model.ts:428-434` (`gap = endSeconds - ended.end`).
- `apps/kaipu-record/src/renderer/src/features/video-editor/export/export-runner.ts:47-54,86,497-580,706` (`ExportJoinedRecording.webcam`, optional `StartExportArgs.webcamTrack`, `faceDropped` at `:521`, bitmap closes at `:562-578`).
- `apps/kaipu-record/src/renderer/src/features/video-editor/media-switch.ts:161,165-177,397,417-437` (`setAxis` calls `fallBack()`, `attach(key, null)` deletes `key` before calling `fallBack()`).
- `apps/kaipu-record/ui-catalog/catalog/editor-video.ts:336-341,1056-1095` (`levels-off`, `captures-list`, `captures-hover` under `profile: "default"`).

## Scope

In scope:

- Fixing L1–L6.
- Setting `"timeline-levels": { default: false, darwin: true }` in `src/shared/analytics.ts`.
- Updating `ui-catalog` off-side profile pins, `analytics-and-flags.mdx`, and unit tests.

Out of scope:

- Joined-recording audio waveforms in Audio lane and `ExportSheet` joined-audio size estimate
  (deferred in `00-overview.md`).
- Touching `timeline-levels-isolation.test.ts` invariants (`export/` must remain flag-free).
- Enabling `timeline-levels` on Windows or Linux (`default: false`).

## Design

Files to touch:

| Action | Path                                                                                                                                                 | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Modify | `apps/kaipu-record/src/shared/analytics.ts`                                                                                                          | Set `"timeline-levels": { default: false, darwin: true }`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Modify | `apps/kaipu-record/src/renderer/src/features/video-editor/slide-assets.ts:19-33,79-93`                                                               | Add `revokeAsset(assetId: string, expectedUrl?: string): void` on `SlideAssetStore` that revokes and deletes `assetId` only if `!expectedUrl \|\| assets.get(assetId)?.url === expectedUrl` (StrictMode-safe so Mount 1 never revokes Mount 2's URL). Have `restoreAsset` return the created `SlideAsset` (containing `url`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Modify | `apps/kaipu-record/src/renderer/src/pages/video-editor/video-editor-page.tsx:528-573,1336-1410,1458-1483,1605-1668,2649,2751`                        | (a) Replace `source.durationSeconds` with `axisEnd` at lines `1336`, `1458`, `1605`, `2649`, and `2751`, and add `axisEnd` to the `useCallback` deps of `startVideoExport`, `gifJobArgs`, and `handleCaptureFrame` (L1); (b) wrap each `await assetStoreRef.current.restoreAsset(...)` in per-asset `try/catch`: in `catch`, if `cancelled` return, else `console.warn("[video-editor] skipping unreadable saved asset", assetId, error)` and continue (keeping `t("restored")` for the valid session even if all optional assets fail); after `await`, if `cancelled` became `true`, call `assetStoreRef.current.revokeAsset(assetId, restored.url)` and return (L3); (c) compute `const saved = captureOriginAt(axis, scene.sources, source.assetId, frame.sourceSeconds)` **before** `titleSeconds` and set `const titleSeconds = saved ? saved.localSeconds : (frame.sourceSeconds ?? frame.timelineSeconds)` (L4). |
| Modify | `apps/kaipu-record/src/renderer/src/features/video-editor/export/export-runner.ts:497-580,706`                                                       | (a) Compute `openedWebcamDropped = plan.webcam !== null && args.webcamTrack != null && webcam === null` (note `!= null` for optional `undefined`!), and track `joinedWebcamDropped = true` whenever any used joined entry has `plan.webcam !== null && entry.webcam != null && joinedWebcam === null` (fetch failure; worker `"webcam-error"` at `:596-599` stays unchanged); set `let faceDropped = openedWebcamDropped \|\| joinedWebcamDropped;` (L2); (b) track every created `ImageBitmap` (from `overlays`, `slides`, `mediaImages`) in one `createdBitmaps: ImageBitmap[]` array incrementally as each resolves, remove the now-redundant `:563` `mediaImages` close loop so `finally` never double-closes, set `transferred = true` right after `postMessage`, and in `finally` close every bitmap in `createdBitmaps` when `!transferred` (L6).                                                                |
| Modify | `apps/kaipu-record/src/renderer/src/features/video-editor/media-switch.ts:161,165-177,417-437`                                                       | In `attach(key, null)` (`:169-175`), capture `const wasMuted = previous ? previous.muted : false;` **before** `this.elements.delete(key)` and pass it into `fallBack(wasPlaying, wasMuted)`; keep both parameters optional in `fallBack(wasPlayingBefore?: boolean, wasMutedBefore?: boolean)` (defaulting `const wasMuted = wasMutedBefore ?? this.medium(previousKey).muted;` inside the body after `previousKey` is resolved so `this.fallBack()` at `:161` stays valid) and assign `opened.muted = wasMuted` **before** `opened.play()` and clearing `this.active = null` (L5).                                                                                                                                                                                                                                                                                                                                     |
| Modify | `apps/kaipu-record/ui-catalog/profiles.ts`, `ui-catalog/catalog/editor-video.ts:336-341,1056-1095`                                                   | Add `"timeline-levels-off"` profile (`seed: "demo", flags: { "timeline-levels": false }`) and assign it to `levels-off`, `captures-list`, and `captures-hover`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Modify | Tests: `video-editor-page.test.tsx`, `video-editor-page.render-count.test.tsx`, `export-runner.test.ts`, `media-switch.test.ts`, `analytics.test.ts` | Add regression tests for L1–L6 and macOS default `true` / non-macOS `false`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Modify | `apps/documentation/src/content/docs/desktop/analytics-and-flags.mdx`                                                                                | Update `timeline-levels` row to `macOS: on / Win & Linux: off`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

Contract:

```ts
// export-runner.ts faceDropped (L2):
const openedWebcamDropped = plan.webcam !== null && args.webcamTrack != null && webcam === null;
// Inside joined-files fetch loop:
// if (plan.webcam !== null && entry.webcam != null && joinedWebcam === null) joinedWebcamDropped = true;
let faceDropped = openedWebcamDropped || joinedWebcamDropped;

// slide-assets.ts (L3):
revokeAsset(assetId: string, expectedUrl?: string): void; // StrictMode-safe URL revocation

// media-switch.ts (L5):
private fallBack(wasPlayingBefore?: boolean, wasMutedBefore?: boolean): void; // both optional; sets opened.muted before opened.play()
```

Reuse:

- `apps/kaipu-record/src/renderer/src/pages/video-editor/video-editor-page.tsx:676` (`axisEnd`) — already computed for `useCameraPath` and `activityMarks`.
- `apps/kaipu-record/src/renderer/src/features/video-editor/slide-assets.ts` (`dropMediaWithoutAsset`).

| Edge case                                                                                       | Expected behavior                                                                                                                                         |
| ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Joined recording has webcam override near end (`offset >= 3600`)                                | Slide-return animates smoothly in preview, MP4, GIF, and still capture                                                                                    |
| Opened recording has `webcamTrack === undefined` or `null`; joined recording has `entry.webcam` | `openedWebcamDropped` is `false` → `faceDropped === false`, reuse fingerprint preserved                                                                   |
| Opened recording has `webcamTrack`; joined recording's `entry.webcam` fetch returns `null`      | `joinedWebcamDropped` is `true` → `faceDropped === true`, broken export not reused                                                                        |
| One or all PNGs in `saved.assets` are corrupt on session restore                                | Each corrupt asset logged via `console.warn` and skipped; `dropMediaWithoutAsset` removes only those items; rest of session restored with `t("restored")` |
| Editor unmounts mid-`restoreAsset` (including StrictMode double-mount)                          | `revokeAsset(assetId, restored.url)` revokes only Mount 1's URL without clobbering Mount 2                                                                |
| Frame captured at 00:05 of joined recording (`offset = 3600`) or on a slide (`saved == null`)   | Joined clip titles `00m05s`; slide falls back to `frame.timelineSeconds`                                                                                  |
| Undo join while paused on muted or unmuted joined clip (`attach(key, null)` or `setAxis`)       | `wasMuted` preserved; `opened.muted` set before `opened.play()`                                                                                           |
| `createImageBitmap` throws mid-`Promise.all` or export cancelled during `recordingCreate`       | Every already-created bitmap in `createdBitmaps` is closed in `finally`                                                                                   |
| Windows/Linux with `timeline-levels: false`                                                     | Add from Library hidden; existing floating items still preview and export                                                                                 |

Decisions: settled — keep `timeline-levels-isolation.test.ts` strictly unchanged; zero flag code
inside `export/`.

## Acceptance criteria

- [ ] **AC1** (mechanical) `flagDefault("timeline-levels", "darwin")` is `true`, and `false` on `"win32"` and `"linux"` — test `"timeline-levels defaults true only on darwin"` in `apps/kaipu-record/src/shared/analytics.test.ts`.
- [ ] **AC2** (judgment) `video-editor-page.tsx` passes `axisEnd` to MP4 export, GIF export, still capture, `WebcamLayer`, and `WebcamMarks` (updating `useCallback` deps), and uses `saved.localSeconds` for joined frame capture titles — tests in `apps/kaipu-record/src/renderer/src/pages/video-editor/video-editor-page.test.tsx`.
- [ ] **AC3** (judgment) `export-runner.ts` computes `faceDropped` accurately for joined-only webcams (including `webcamTrack === undefined`) and failed joined webcams, and closes all created `ImageBitmap`s on cancel or partial failure — tests in `apps/kaipu-record/src/renderer/src/features/video-editor/export/export-runner.test.ts`.
- [ ] **AC4** (judgment) A single corrupt asset in `restoreAsset` drops only that media item without wiping the saved session, and unmounting mid-restore calls `revokeAsset(assetId, restored.url)` — test `"keeps the rest of a saved session when one floating-image asset fails to restore"` in `apps/kaipu-record/src/renderer/src/pages/video-editor/video-editor-page.test.tsx`.
- [ ] **AC5** (judgment) `MediaSwitch.attach(key, null)` preserves `wasMuted` before deleting the element and `fallBack()` sets `opened.muted` before `opened.play()` — test `"restores opened video mute state when falling back from a detached joined clip"` in `apps/kaipu-record/src/renderer/src/features/video-editor/media-switch.test.ts`.
- [ ] **AC6** (judgment) `timeline-levels-isolation.test.ts` and `ui-catalog/coverage.test.ts` pass, `analytics-and-flags.mdx` is updated, and `TURBO_DAEMON=false bun run verify:local` exits `0`.

## Verification

```sh
bun run --cwd apps/kaipu-record test -- \
  src/shared/analytics.test.ts \
  src/renderer/src/features/video-editor/export/export-runner.test.ts \
  src/renderer/src/features/video-editor/export/timeline-levels-isolation.test.ts \
  src/renderer/src/features/video-editor/media-switch.test.ts \
  src/renderer/src/pages/video-editor/video-editor-page.test.tsx \
  src/renderer/src/pages/video-editor/video-editor-page.render-count.test.tsx \
  ui-catalog/coverage.test.ts
TURBO_DAEMON=false bun run verify:local
```

Before the fix, `media-switch.test.ts` fails because `opened.muted` stays `true` after `attach("B", null)`, `export-runner.test.ts` fails because `faceDropped` is `true` when only a joined recording has a webcam, and `video-editor-page.test.tsx` fails because a throwing `restoreAsset` resets the scene to `initialScene`; after the fix, every command exits `0`.

## Stop and escalate if

- `video-editor-page.render-count.test.tsx` exceeds its render-count budget when `timeline-levels` defaults to `true` on `darwin` — investigate the extra render before touching any budget assertion.
- `timeline-levels-isolation.test.ts` or `ui-catalog/coverage.test.ts` fails.
