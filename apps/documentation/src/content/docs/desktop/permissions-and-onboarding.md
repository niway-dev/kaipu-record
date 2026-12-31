---
title: Permissions and onboarding
description: How the desktop app checks and requests OS permissions, and the first-run flow that asks for them.
lastVerified: 2026-12-28
paths:
  - apps/kaipu-record/src/main/permissions.ts
  - apps/kaipu-record/src/main/recording-sources.ts
  - apps/kaipu-record/src/renderer/src/features/permissions
  - apps/kaipu-record/src/renderer/src/features/onboarding
---

## What it does

On first launch a full-window flow asks for Screen Recording and Microphone access (Camera is optional), teaches the global shortcuts and offers the transcription model and usage sharing. It can be replayed from Settings. Afterwards, recording surfaces show what is still missing and link to the right OS settings pane.

## How it works

1. **Steps:** `stepsFor` builds welcome → permissions → shortcuts → transcription (only when the engine is available and the default model is missing or failed) → privacy → done.
2. **Status:** `permissions.ts` in main reports granted or denied per permission. macOS gates screen, microphone and camera; Windows gates only microphone and camera; Linux reports everything as granted.
3. **Request:** a granted permission returns at once. An undetermined macOS microphone or camera uses `askForMediaAccess`; an undetermined screen permission is nudged with a 1×1 `desktopCapturer` call; otherwise the matching settings pane opens (macOS privacy panes, `ms-settings:` on Windows).
4. **Refresh:** `use-permissions.ts` re-reads status when the window regains focus.
5. **Accessibility** (macOS only, for zoom on clicks) is requested from onboarding and from the "Zoom on clicks" row in Settings.
6. **Gating:** only the permissions step blocks. Until screen and microphone are granted it cannot be advanced or jumped past.
7. **Persistence:** completion and "privacy seen" are flags in `localStorage` (`kaipu.onboarding.*`). Someone who finished onboarding before the privacy step existed gets a one-time notice instead.

## Decisions

- **Request through the OS prompt when it can still appear, otherwise deep-link to the pane.** macOS shows each prompt only once, so a second request would do nothing. _Rejected:_ always opening System Settings, which skips the one-click grant.
- **Camera is optional.** A take without a webcam is complete. _Rejected:_ blocking onboarding on it.
- **Sharing usage and crash reports is shown with its toggle inside onboarding**, so people see it before using the app. _Rejected:_ a settings-only toggle. See [Analytics and flags](/desktop/analytics-and-flags/).
- **Choosing a default source lists screens without thumbnails**, which captures nothing; only the open picker screenshots screens and windows. _Rejected:_ always fetching thumbnails, which made the Capture Panel wait for a screenshot of every window.

## Gotchas

- macOS may apply a new Screen Recording grant only after the app restarts.
- Without that permission macOS returns blank thumbnails, not an error.
- `KAIPU_DISABLE_SCREEN_CAPTURE=1` makes permission requests return false and sources come back empty, without touching the OS; tests use it.
- A failed status read counts as denied on macOS and as granted elsewhere.
- The onboarding window has a minimum height of 720, so a step cannot be clipped by a small window.
- Keyboard: Enter advances unless a button, input or link has focus; Esc closes (a running demo first).
- The app language is not seeded from the OS locale: a first run is in English.
