import { describe, expect, it } from "vitest";
import { shouldForceXWayland } from "./linux-display-server";

const check = (
  env: NodeJS.ProcessEnv,
  overrides: { platform?: NodeJS.Platform; hasOzoneSwitch?: boolean } = {},
): boolean =>
  shouldForceXWayland({
    platform: "linux",
    hasOzoneSwitch: false,
    env,
    ...overrides,
  });

describe("shouldForceXWayland", () => {
  it("forces XWayland on a Wayland session", () => {
    expect(check({ XDG_SESSION_TYPE: "wayland" })).toBe(true);
    expect(check({ WAYLAND_DISPLAY: "wayland-0" })).toBe(true);
  });

  it("does nothing on other platforms", () => {
    expect(check({ XDG_SESSION_TYPE: "wayland" }, { platform: "darwin" })).toBe(false);
    expect(check({ XDG_SESSION_TYPE: "wayland" }, { platform: "win32" })).toBe(false);
  });

  it("respects an explicit ozone platform switch", () => {
    expect(check({ XDG_SESSION_TYPE: "wayland" }, { hasOzoneSwitch: true })).toBe(false);
  });

  it("keeps native Wayland when KAIPU_NATIVE_WAYLAND=1", () => {
    expect(check({ XDG_SESSION_TYPE: "wayland", KAIPU_NATIVE_WAYLAND: "1" })).toBe(false);
  });

  it("leaves an X11 session alone", () => {
    expect(check({ XDG_SESSION_TYPE: "x11" })).toBe(false);
    expect(check({})).toBe(false);
  });
});
