import { launchAdminMode } from "../admin-mode";
import { activeFlagOverrides } from "../flag-overrides";
import { flagDefault, isReleaseFlag } from "@shared/analytics";

/**
 * Whether a screenshot may be taken during a take (the `capture-while-recording` flag,
 * NIW2-688). macOS only: it relies on `setContentProtection` hiding the overlay from the
 * recording, which Windows does not give us yet.
 *
 * Main has no PostHog client, so the renderer reports the resolved flag (`screenshot:capture-while-
 * recording-flag`); a local `KAIPU_FLAG_OVERRIDES` pin wins over it (unpackaged builds only).
 * Until the renderer reports (`null`), the platform default and Admin mode decide.
 */
let reported: boolean | null = null;

export function setReportedCaptureWhileRecording(value: boolean | null): void {
  reported = value;
}

export function resolveCaptureWhileRecording(input: {
  platform: NodeJS.Platform;
  override: boolean | undefined;
  reported: boolean | null;
  adminMode?: boolean;
}): boolean {
  const fallback =
    input.adminMode && isReleaseFlag("capture-while-recording", input.platform)
      ? true
      : flagDefault("capture-while-recording", input.platform);
  return input.platform === "darwin" && (input.override ?? input.reported ?? fallback);
}

export function captureWhileRecordingEnabled(
  platform: NodeJS.Platform = process.platform,
): boolean {
  return resolveCaptureWhileRecording({
    platform,
    override: activeFlagOverrides()["capture-while-recording"],
    reported,
    adminMode: launchAdminMode(),
  });
}
