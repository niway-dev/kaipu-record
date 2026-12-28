import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readPackageType, shouldAutoInstallOnQuit } from "./install-on-quit";

describe("shouldAutoInstallOnQuit", () => {
  it("never installs on quit for a .deb or .rpm, which would ask for root when the window closes", () => {
    expect(shouldAutoInstallOnQuit("linux", "deb")).toBe(false);
    expect(shouldAutoInstallOnQuit("linux", "rpm")).toBe(false);
  });

  it("keeps quit-time install for an AppImage, which has no package-type file", () => {
    expect(shouldAutoInstallOnQuit("linux", null)).toBe(true);
  });

  it("keeps quit-time install on macOS and Windows", () => {
    expect(shouldAutoInstallOnQuit("darwin", null)).toBe(true);
    expect(shouldAutoInstallOnQuit("win32", null)).toBe(true);
  });

  it("keeps quit-time install for any package-type other than deb and rpm", () => {
    expect(shouldAutoInstallOnQuit("linux", "unknown")).toBe(true);
    expect(shouldAutoInstallOnQuit("linux", "")).toBe(true);
  });

  it("only reads package-type on Linux", () => {
    expect(shouldAutoInstallOnQuit("darwin", "deb")).toBe(true);
  });
});

describe("readPackageType", () => {
  let dir: string | null = null;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });

  it("returns null when the file is missing (an AppImage)", () => {
    dir = mkdtempSync(join(tmpdir(), "kaipu-package-type-"));
    expect(readPackageType(dir)).toBeNull();
  });

  it("returns the trimmed contents electron-builder wrote", () => {
    dir = mkdtempSync(join(tmpdir(), "kaipu-package-type-"));
    writeFileSync(join(dir, "package-type"), "deb\n");
    expect(readPackageType(dir)).toBe("deb");
  });

  it("returns null when there is no resources path at all", () => {
    expect(readPackageType(undefined)).toBeNull();
  });
});
