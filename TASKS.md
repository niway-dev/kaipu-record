# Zoom v3 issue 01: coupled camera kinematics

Spec: apps/documentation/src/content/docs/plans/zoom-v3/01-coupled-camera-kinematics.md

## Done

- Motion presets, ramps and legacy smoothing mapping in zoom-model.ts.
- Optional `preset` parsed by session.ts (absent stays absent).
- ZOOM_COMPOSE_REVISION in export-reuse.ts.

## Left

- Rewrite camera-path.ts simulation (log-scale, coupled center, chained handoff, off-display).
- Rewrite camera-path tests and the incremental parity tests.
- cameraVelocityAt and isCameraMovingAt.
- Flip the spec status banner; run the four checks.

## Next step

Write the failing camera-path tests for the three defects.
