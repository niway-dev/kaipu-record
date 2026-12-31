import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { createDeepLinkRouter } from "./deep-link-router";

const OLD_SIGN_IN_LINK = "kaipu:/auth/callback#token=SECRET";

let info: MockInstance<Console["info"]>;

beforeEach(() => {
  info = vi.spyOn(console, "info").mockImplementation(() => {});
});

afterEach(() => vi.restoreAllMocks());

describe("createDeepLinkRouter", () => {
  it("cold start: holds a link that arrived before the app was ready, then delivers it once", () => {
    const router = createDeepLinkRouter();

    // macOS open-url fires before ready; Windows/Linux put it in our own argv.
    router.receive("kaipu://billing/refresh");
    expect(router.receiveArgv(["C:\\Kaipu\\kaipu-record.exe", "kaipu://billing/refresh"])).toBe(
      true,
    );
    expect(info).not.toHaveBeenCalled();

    router.start();

    expect(info).toHaveBeenCalledTimes(2);
  });

  it("a normal launch (no link in argv) delivers nothing", () => {
    const router = createDeepLinkRouter();
    expect(router.receiveArgv(["/Applications/Kaipu Record.app/Contents/MacOS/Kaipu Record"])).toBe(
      false,
    );
    router.start();
    expect(info).not.toHaveBeenCalled();
  });

  it("ignores a sign-in link, and never logs what it carries", () => {
    const router = createDeepLinkRouter();
    router.start();

    router.receive(OLD_SIGN_IN_LINK);
    router.receive("https://example.com/not-ours");

    expect(info).toHaveBeenCalledTimes(1);
    expect(info.mock.calls[0]![0]).toContain("/auth/callback");
    expect(JSON.stringify(info.mock.calls)).not.toContain("SECRET");
  });
});

describe("single instance", () => {
  it("the main process takes one lock: the plugin's setupMain (a second lock + handler) is not wired", () => {
    const sources = ["index.ts", "services/browser-sign-in.ts"].map((file) =>
      readFileSync(join(__dirname, file), "utf8"),
    );
    const code = sources.join("\n").replace(/\/\/.*$/gm, "");
    expect(code.match(/requestSingleInstanceLock\(/g)).toHaveLength(1);
    expect(code).not.toMatch(/setupMain\(/);
  });
});
