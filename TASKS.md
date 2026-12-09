# Tasks: overlay/shade issue 01 (window origin offset contract)

Design: apps/documentation/src/content/docs/plans/overlay-shade-alignment/01-window-origin-offset-contract.md

## Done

- `CaptureOverlayWindows` measures a per-window `windowOffset` (omitted when zero; re-measured after show).

- IPC fields `windowOffset` on `RecordingShadeView` and `OverlayState`; `RecordingShadeWindow` measures and sends it (re-measured after show).

- Shared helpers `windowOriginOffset`, `displayRectToWindowLocal`, `windowPointToDisplay` + tests.

## Left

- Renderer translation: `RecordingShade`, `FrameBox`, `CaptureOverlay`, `WindowPicker`.

## Next step

- RecordingShade renderer test (`.area`/`.border`/tag), then implementation.
