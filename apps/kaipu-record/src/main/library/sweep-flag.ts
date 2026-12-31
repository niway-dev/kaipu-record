// Rationale and contracts: features/library-sweep.md
import { flagDefault, isReleaseFlag } from "@shared/analytics";
import { launchAdminMode } from "../admin-mode";
import { activeFlagOverrides } from "../flag-overrides";

let reported: boolean | null = null;

export function setReportedLibrarySweep(enabled: boolean | null): void {
  reported = enabled;
}

export function reportLibrarySweepFlag(enabled: boolean): void {
  reported = enabled;
}

export function resolveLibrarySweepEnabled(input: {
  platform: NodeJS.Platform;
  override: boolean | undefined;
  reported: boolean | null;
  adminMode?: boolean;
}): boolean {
  if (input.override !== undefined) return input.override;
  if (input.reported !== null) return input.reported;
  if (input.adminMode && isReleaseFlag("library-sweep", input.platform)) return true;
  return flagDefault("library-sweep", input.platform);
}

export function librarySweepEnabled(platform: NodeJS.Platform = process.platform): boolean {
  return resolveLibrarySweepEnabled({
    platform,
    override: activeFlagOverrides()["library-sweep"],
    reported,
    adminMode: launchAdminMode(),
  });
}

export function resetLibrarySweepFlagForTest(): void {
  reported = null;
}
