import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useDesktopPlatform } from "./use-desktop-platform";

afterEach(() => {
  vi.unstubAllGlobals();
});

function platformFor(userAgent: string, maxTouchPoints = 0) {
  vi.stubGlobal("navigator", { userAgent, maxTouchPoints });
  return renderHook(() => useDesktopPlatform()).result.current;
}

describe("useDesktopPlatform", () => {
  it("names the desktop OS for the sign-in banner", () => {
    expect(platformFor("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")).toBe("Mac");
    expect(platformFor("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe("Windows");
    expect(platformFor("Mozilla/5.0 (X11; Linux x86_64)")).toBe("Linux");
  });

  it("names nothing for a browser it cannot classify", () => {
    expect(platformFor("Mozilla/5.0 (X11; Linux aarch64)")).toBeNull();
  });

  it("stays silent when disabled", () => {
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (X11; Linux x86_64)" });
    expect(renderHook(() => useDesktopPlatform(false)).result.current).toBeNull();
  });
});
