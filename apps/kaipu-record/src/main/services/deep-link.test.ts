import { describe, expect, it } from "vitest";
import { findDeepLinkInArgv, parseDeepLink } from "./deep-link";

describe("parseDeepLink", () => {
  it("reads the path, never the query or fragment", () => {
    expect(parseDeepLink("kaipu:/auth/callback#token=abc_DEF-123")).toEqual({
      path: "/auth/callback",
    });
    expect(parseDeepLink("kaipu://billing/refresh?code=abc")).toEqual({ path: "/billing/refresh" });
  });

  it("accepts either slash spelling", () => {
    expect(parseDeepLink("kaipu:/something/else")).toEqual({ path: "/something/else" });
    expect(parseDeepLink("kaipu://something/else")).toEqual({ path: "/something/else" });
  });

  it("ignores anything that is not a Kaipu link", () => {
    expect(parseDeepLink("https://kaipu.app/auth/callback#token=abc")).toBeNull();
    expect(parseDeepLink("/Applications/Kaipu.app")).toBeNull();
    expect(parseDeepLink("kaipu:")).toEqual({ path: "" });
  });
});

describe("findDeepLinkInArgv", () => {
  it("finds the link at the end of a packaged Windows command line", () => {
    const argv = [
      "C:\\Program Files\\Kaipu Record\\kaipu-record.exe",
      "kaipu:/auth/callback#token=x",
    ];
    expect(findDeepLinkInArgv(argv)).toBe("kaipu:/auth/callback#token=x");
  });

  it("finds it among the extra arguments of a dev launch", () => {
    const argv = ["electron", ".", "--inspect=5858", "kaipu:/auth/callback#token=x"];
    expect(findDeepLinkInArgv(argv)).toBe("kaipu:/auth/callback#token=x");
  });

  it("is null for a normal launch (cold start without a link)", () => {
    expect(
      findDeepLinkInArgv(["/Applications/Kaipu Record.app/Contents/MacOS/Kaipu Record"]),
    ).toBeNull();
    expect(findDeepLinkInArgv([])).toBeNull();
  });
});
