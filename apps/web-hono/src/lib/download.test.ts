import { describe, expect, it } from "vitest";

import { downloadUrls, platformForUrl } from "./download";

describe("platformForUrl", () => {
  it("maps each installer URL to its platform", () => {
    expect(platformForUrl(downloadUrls.macArm64)).toBe("mac-arm64");
    expect(platformForUrl(downloadUrls.macX64)).toBe("mac-x64");
    expect(platformForUrl(downloadUrls.windowsX64)).toBe("windows");
    expect(platformForUrl(downloadUrls.linuxAppImage)).toBe("linux-appimage");
    expect(platformForUrl(downloadUrls.linuxDeb)).toBe("linux-deb");
    expect(platformForUrl(downloadUrls.linuxRpm)).toBe("linux-rpm");
  });

  it("points the Linux installers at the stable download/latest names the release publishes", () => {
    expect(downloadUrls.linuxAppImage).toMatch(/\/download\/latest\/kaipu-x86_64\.AppImage$/);
    expect(downloadUrls.linuxDeb).toMatch(/\/download\/latest\/kaipu-amd64\.deb$/);
    expect(downloadUrls.linuxRpm).toMatch(/\/download\/latest\/kaipu-x86_64\.rpm$/);
  });

  it("returns null for a URL that is not an installer", () => {
    expect(platformForUrl("https://example.com/other.dmg")).toBeNull();
    expect(platformForUrl("#download")).toBeNull();
  });
});
