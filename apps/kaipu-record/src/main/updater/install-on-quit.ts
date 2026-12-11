import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Whether electron-updater may install a downloaded update when the app quits.
 *
 * On Linux a `.deb` or `.rpm` is installed by `dpkg` / `dnf`, and electron-updater runs them
 * through `pkexec` / `sudo`. Linux quits when the last window closes (window-close-policy.ts),
 * so quit-time install would raise a root password prompt the moment someone closes the window.
 * Those two packages still update through the "Restart" button, where the prompt is expected.
 *
 * An AppImage replaces itself with no privilege, and macOS and Windows install without a prompt,
 * so all three keep the quit-time install.
 */
export function shouldAutoInstallOnQuit(
  platform: NodeJS.Platform,
  packageType: string | null,
): boolean {
  if (platform !== "linux") return true;
  return packageType !== "deb" && packageType !== "rpm";
}

/**
 * The `package-type` file electron-builder writes next to a deb or rpm's resources, which
 * electron-updater reads to pick its updater. An AppImage has none, so a missing file is `null`.
 */
export function readPackageType(resourcesPath: string | undefined): string | null {
  if (!resourcesPath) return null;
  try {
    return readFileSync(join(resourcesPath, "package-type"), "utf8").trim();
  } catch {
    return null;
  }
}
