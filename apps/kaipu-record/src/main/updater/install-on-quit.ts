import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Whether electron-updater may install a downloaded update when the app quits: false only for a
 * Linux `.deb` or `.rpm` (backlog/linux-desktop, Decisions).
 */
export function shouldAutoInstallOnQuit(
  platform: NodeJS.Platform,
  packageType: string | null,
): boolean {
  if (platform !== "linux") return true;
  return packageType !== "deb" && packageType !== "rpm";
}

/** The `package-type` file next to the resources, or `null` for an AppImage (backlog/linux-desktop, Release builds). */
export function readPackageType(resourcesPath: string | undefined): string | null {
  if (!resourcesPath) return null;
  try {
    return readFileSync(join(resourcesPath, "package-type"), "utf8").trim();
  } catch {
    return null;
  }
}
