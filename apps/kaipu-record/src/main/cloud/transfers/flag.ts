// Rationale and contracts: features/cloud-transfers.md
import { flagDefault, isReleaseFlag } from "@shared/analytics";
import { resolveServerUploads } from "@shared/server-context";
import { launchAdminMode } from "../../admin-mode";
import { launchServer } from "../../servers/launch";
import { activeFlagOverrides } from "../../flag-overrides";

let reported: boolean | null = null;

export function setReportedCloudUploads(enabled: boolean | null): void {
  reported = enabled;
}

export function reportCloudUploadsFlag(enabled: boolean): void {
  reported = enabled;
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
  const flag = resolveCloudUploadsEnabled({
    platform,
    override: activeFlagOverrides()["cloud-uploads"],
    reported,
    adminMode: launchAdminMode(),
  });
  return resolveServerUploads(launchServer(), flag);
}

export function resetCloudUploadsFlagForTest(): void {
  reported = null;
}
