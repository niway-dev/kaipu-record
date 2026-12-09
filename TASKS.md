# Tasks: overlay/shade issue 01 (window origin offset contract)

Design: apps/documentation/src/content/docs/plans/overlay-shade-alignment/01-window-origin-offset-contract.md

## Done

- Shared helpers `windowOriginOffset`, `displayRectToWindowLocal`, `windowPointToDisplay` + tests.

## Left

- IPC type fields (`RecordingShadeView`, `OverlayState`).
- Main measurement: `RecordingShadeWindow`, `CaptureOverlayWindows`.
- Renderer translation: `RecordingShade`, `FrameBox`, `CaptureOverlay`, `WindowPicker`.

## Next step

- Add `windowOffset` to the IPC types, then main-process tests.
