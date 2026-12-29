import { flagDefault, isReleaseFlag } from "@shared/analytics";
import { launchAdminMode } from "../../admin-mode";
import { activeFlagOverrides } from "../../flag-overrides";

/**
 * The `cloud-uploads` release flag on the main side. The renderer resolves PostHog and reports
 * it; a local dev pin wins, Admin mode elevates a release flag, and the code default is off.
 */
let reported: boolean | null = null;

export function setReportedCloudUploads(enabled: boolean | null): void {
  reported = enabled;
}

export function reportCloudUploadsFlag(enabled: boolean): void {
  // A dev pin wins; keep the last real report until the pin is cleared (same rule as image-text).
  if (activeFlagOverrides()["cloud-uploads"] === undefined || reported === null) {
    reported = enabled;
  }
}

export function resolveCloudUploadsEnabled(input: {
  platform: NodeJS.Platform;
  override: boolean | undefined;
  reported: boolean | null;
  adminMode?: boolean;
}): boolean {
  if (input.override !== undefined) return input.override;
  if (input.reported !== null) return input.reported;
  if (input.adminMode && isReleaseFlag("cloud-uploads", input.platform)) return true;
  return flagDefault("cloud-uploads", input.platform);
}

export function cloudUploadsEnabled(platform: NodeJS.Platform = process.platform): boolean {
  return resolveCloudUploadsEnabled({
    platform,
    override: activeFlagOverrides()["cloud-uploads"],
    reported,
    adminMode: launchAdminMode(),
  });
}

/** Test seam: forget the reported value between tests. */
export function resetCloudUploadsFlagForTest(): void {
  reported = null;
}
