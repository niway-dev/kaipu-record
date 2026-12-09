# Zoom v3 issue 01: coupled camera kinematics

Spec: apps/documentation/src/content/docs/plans/zoom-v3/01-coupled-camera-kinematics.md

## Done

- Motion presets, ramps and legacy smoothing mapping in zoom-model.ts.
- Optional `preset` parsed by session.ts (absent stays absent).
- ZOOM_COMPOSE_REVISION in export-reuse.ts.
- camera-path.ts rewritten: log-scale coupled projection, chained hand-off, off-display guard,
  cameraVelocityAt, isCameraMovingAt; camera-path tests and incremental parity tests.

## Left

- Full checks (vitest, types, oxlint, oxfmt) and flip the spec status banner.

## Next step

Run the four checks and flip the banner.
