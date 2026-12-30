---
title: Recording pipeline
description: How a take is captured, mixed and encoded in the renderer, written to the vault by main, and controlled by floating windows.
lastVerified: 2026-12-28
paths:
  - apps/kaipu-record/src/renderer/src/features/recording
  - apps/kaipu-record/src/renderer/src/features/watermark
  - apps/kaipu-record/src/main/recording
  - apps/kaipu-record/src/main/index.ts
  - apps/kaipu-record/src/shared/recording-quality.ts
  - apps/kaipu-record/src/shared/capture-geometry.ts
  - apps/kaipu-record/src/shared/recording-capture.ts
---

## What it does

Kaipu records a display, an area of a display or a window to an MP4 in the active workspace, with microphone, system audio and an optional webcam. The main window hides while a take runs; a floating control bar pauses and stops it, and a camera bubble shows the webcam. After Stop the app opens the new recording in the Library.

## How it works

1. **Ownership:** `recorder-store.ts` is a module singleton in the main window's renderer. It holds the engine, the writer session and the countdown, so navigation or a page remount never drops a take.
2. **Acquire during the countdown (3, 5 or off):** it creates the session file, then prepares the engine and cursor track without encoding. If something a prepared engine cannot change live differs at zero (source, area, quality, watermark, webcam on/off or device, a switch between two mics), it releases and acquires again.
3. **Begin:** main hides the app (the take waits 50 ms when the window was on screen), then `output.start()` runs and the clock starts. A start has a 10 s timeout.
4. **Encode:** `recorder-engine.ts` captures the screen at native resolution, fits it under the quality cap keeping the aspect ratio (never upscaling), and feeds mediabunny (H.264 `realtime`, on the hardware encoder when there is one, and AAC). A canvas compositor runs only to resize, burn the badge or crop an area.
5. **Write:** `StreamTarget` chunks go to `recording-writer.ts`, which writes each at its `position` into a `.part` file in the vault's `.kaipu/tmp/`. A synced workspace stages outside the synced folder and places the file by rename.
6. **Stop:** the bar shows "Saving…" (at least 600 ms), the engine flushes, main moves the file into the vault, the app navigates to `/library/<id>`, and only then does the main window reappear.
7. **Shared state:** `recording-hub.ts` is the single source of truth for `RecordingActivity` and `RecordingSettings`. Each window queries it on mount and subscribes, so the Record page and the Capture Panel cannot start two takes.

### Audio graph

Microphone and system audio mix in one `AudioContext` (fixed sample rate) into one continuous track. Each stage has its own `GainNode`, so mute, level and ducking never overwrite each other.

```
mic    → analyser (meter + ducking, raw signal)
mic    → level gain → mute gain → destination
system → volume gain → duck gain → mute gain → destination
```

Mute is gain 0, so toggles work mid-take with no gap in the file. Ducking (`ducking.ts`) lowers system audio to 0.3 while the mic is above -40 dBFS and restores it 400 ms after speech stops. Changing noise suppression reopens the same device; switching devices mid-take is not supported. Settings and decisions: [Mic and System audio settings](/backlog/mic-and-system-audio-settings/).

### Area recording

The source is still the display's whole capture; the area (display id, display-relative DIP rectangle) travels in `RecordingSettings.area`. Only main sets it (`selectArea`), together with that display's source; a display change drops both. `areaEncodePlan` maps the rectangle to track pixels and the compositor draws only that. The shade dims outside it and the cursor track is normalized to it. It is chosen on the capture overlay, which offers Free, 16:9, 9:16 and 1:1 locks. A camera bubble the area cannot hold is hidden.

## Modes & flags

- **Native capture** (flag `native-cursor-capture`, macOS): screen or window video comes from a native helper with no cursor in the pixels; Chromium stays open for audio and the thumbnail, so the screen is acquired twice. Ineligible takes (watermark, no cursor tracking, helper failure) fall back to Chromium. See [native cursor capture](/features/native-cursor-capture/).
- **Webcam:** where the OS can exclude a window from capture, the camera records into its own file on the screen's clock and the bubble is content-protected. On Linux and Windows before build 19041 the bubble is recorded inside the screen. See [webcam](/features/webcam/).
- **"Made with Kaipu" badge:** off by default; burned into the video only when the user turns it on.

## Decisions

### Why mediabunny and not FFmpeg

- **Live capture is mediabunny over WebCodecs, with no `MediaRecorder` and no FFmpeg.** It yields a seekable MP4 in one pass, encodes on hardware and ships no per-architecture binary. _Rejected:_ `MediaRecorder` plus an FFmpeg remux (broken WebM headers, a second CPU-bound pass); ffmpeg.wasm (far slower than hardware encode). _Reopen when:_ a codec or filter graph WebCodecs cannot produce is required.
- **Where the system has no AAC encoder, a software one is used** (`lib/aac-encoder.ts`, `@mediabunny/aac-encoder`, FFmpeg's AAC in WASM). Chromium encodes AAC only through macOS and Windows, so on Linux every take, and every export with sound, failed. The check is `canEncodeAudio`, not the platform. It needs `worker-src blob:` and `'wasm-unsafe-eval'` in the renderer CSP, on every platform because the policy is one static tag. _Rejected:_ Opus in the MP4, which many players and sites that receive the file do not play. _Reopen when:_ Electron on Linux encodes `mp4a.40.2` itself.
- **The software encoder's queue holds 3 s of audio, not mediabunny's 80 ms.** It starts its worker when the first sample arrives, and samples past the limit become silence at the start of the take. The limit is a private field, pinned by a test. _Reopen when:_ mediabunny exposes the limit or an encoder warm-up.
- **Hardware H.264 is asked for only after the machine says it has it** (`encoder-acceleration.ts`). `prefer-hardware` is not a hint: with no hardware encoder Chromium refuses the configuration and the take never starts. _Rejected:_ `no-preference` everywhere, which gives up the hardware encoder on Macs that have one.
- **The MP4 is written with `fastStart: false`** (`moov` at the end), so chunks reach disk as they encode. _Rejected:_ in-memory fast start, which holds the whole take in renderer RAM and loses it on a crash.
- **Compositing is canvas work** (area crop, resize, badge). _Rejected:_ a filter graph or native crop for one source rectangle. _Reopen when:_ the compositor shows sustained dropped frames, or Chromium Region Capture covers screen sources.
- **The engine is prepared during the countdown but not started**, so the take begins at zero instead of spending about a second in "Starting…". _Rejected:_ starting and pausing the sources, because mediabunny fails on a source paused before its first frame.
- **The webcam is a second file, not composited**, so the editor can move, mirror and hide it. _Rejected:_ burning it into the screen (kept only as the fallback where windows cannot be excluded). _Reopen when:_ Linux or old Windows gains window exclusion.
- **The cursor track is normalized to the recorded rectangle once, at the writer.** _Rejected:_ subtracting the area offset in every consumer.

## Gotchas

- A macOS dev build rejects the combined video and loopback-audio `getUserMedia`; the engine falls back to video only. The packaged app and Windows record system audio.
- A recorder track from a canvas never ends, so failure detection watches the original screen track.
- Every failure path must restore the app: start failures call `recordingStop()`, a finalize failure aborts the session, a dead renderer triggers `hub.forceReset()`, and closing or quitting mid-take asks first and waits up to 5 s for the save.
- Leftover `.part` files older than 2 minutes are recovered at launch; younger ones may belong to another instance.
- On macOS, stop re-asserts the Dock activation policy and focuses the app, or it can vanish from Cmd+Tab. See [Space membership](/desktop/overlay-and-shade-windows/#space-membership).

### Floating windows

- A transparent window needs `backgroundColor: "#00000000"`, and a CSS shadow must fit inside its transparent margin, or a dark box appears.
- The control bar is hidden on stop, not destroyed; it resets to "Starting…" or the next take shows the old "Saving…".
- The camera bubble is never destroyed mid-take under native capture, and screenshot hiding does nothing while a take or countdown runs.
- The bar is content-protected unless "Show bar in recording" is on.
