# Zoom v3 issue 04: smooth export cadence and hi-res capture

Done:

- Frame-rate cap with a ramp rate (`createFrameRateCap(maxFps, rampFps)`, `keep(ts, ramp)`).
- Tiers: 30 fps cap, 60 fps ramps, new encode revision, estimates, worker wiring, probe, software fallback, ZOOM_COMPOSE_REVISION.
- Recording quality: Balanced captures at a 1440p cap; one-time settings migration (recordingQualityVersion).

Left:

- Run the done checks (vitest, check-types, oxlint), flip the plan doc banner (own commit).
