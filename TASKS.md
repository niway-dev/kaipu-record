# Tasks: overlay/shade issue 01 (window origin offset contract)

Design: apps/documentation/src/content/docs/plans/overlay-shade-alignment/01-window-origin-offset-contract.md

## Done

- Overlay renderer translation: `FrameBox`, `ScreenCard`, `WindowPicker`, `CaptureOverlay` wiring + tests.

- `RecordingShade` paints window-local coordinates from the offset.

- `CaptureOverlayWindows` measures a per-window `windowOffset` (omitted when zero; re-measured after show).

- IPC fields `windowOffset` on `RecordingShadeView` and `OverlayState`; `RecordingShadeWindow` measures and sends it (re-measured after show).

- Shared helpers `windowOriginOffset`, `displayRectToWindowLocal`, `windowPointToDisplay` + tests.

## Left

- Final full checks (test, check-types, lint, oxfmt --check).

## Next step

- Run the full checks, then return status.
