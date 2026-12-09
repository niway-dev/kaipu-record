# Tasks: overlay/shade issue 01 (window origin offset contract)

Design: apps/documentation/src/content/docs/plans/overlay-shade-alignment/01-window-origin-offset-contract.md

## Done

- IPC fields `windowOffset` on `RecordingShadeView` and `OverlayState`; `RecordingShadeWindow` measures and sends it (re-measured after show).

- Shared helpers `windowOriginOffset`, `displayRectToWindowLocal`, `windowPointToDisplay` + tests.

## Left

- Main measurement: `CaptureOverlayWindows` (per-window offset).
- Renderer translation: `RecordingShade`, `FrameBox`, `CaptureOverlay`, `WindowPicker`.

## Next step

- `CaptureOverlayWindows` test, then implementation.
