# Zoom v3 issue 04: smooth export cadence and hi-res capture

Done:

- Frame-rate cap with a ramp rate (`createFrameRateCap(maxFps, rampFps)`, `keep(ts, ramp)`).

Left:

- Tier presets: maxFps 30, rampFps 60, ENCODE_REVISION, estimates, packet counts.
- Worker wiring: ramp flag per frame/fill, probe 60 fps hardware support, software fallback disables ramps.
- ZOOM_COMPOSE_REVISION bump.
- Recording quality: balanced 1440p cap, one-time settings migration.
- Flip the plan doc banner (own commit).

Next: tier presets in export-presets.ts.
