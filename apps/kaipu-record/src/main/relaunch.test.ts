import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cancelRelaunchRequest,
  exitRelaunchingIfRequested,
  relaunchIfRequested,
  requestRelaunchOnQuit,
  startAppAgain,
} from "./relaunch";

afterEach(() => cancelRelaunchRequest());

describe("relaunch on quit", () => {
  it("does nothing unless a relaunch was requested", () => {
    const relaunch = vi.fn();
    relaunchIfRequested(relaunch);
    expect(relaunch).not.toHaveBeenCalled();
  });

  it("relaunches once the quit has passed its guards", () => {
    const relaunch = vi.fn();
    requestRelaunchOnQuit();
    relaunchIfRequested(relaunch);
    expect(relaunch).toHaveBeenCalledOnce();
  });

  it("a quit the user cancelled leaves no relaunch behind for the next quit", () => {
    const relaunch = vi.fn();
    requestRelaunchOnQuit();
    cancelRelaunchRequest(); // the recording / export guard was answered Cancel
    relaunchIfRequested(relaunch);
    expect(relaunch).not.toHaveBeenCalled();
  });

  it("a cancelled quit takes back what was changed for the restart, once", () => {
    const takeBack = vi.fn();
    requestRelaunchOnQuit(takeBack);
    cancelRelaunchRequest();
    cancelRelaunchRequest();
    expect(takeBack).toHaveBeenCalledOnce();
  });

  it("a second request with nothing to undo keeps the first one's", () => {
    const takeBack = vi.fn();
    requestRelaunchOnQuit(takeBack);
    requestRelaunchOnQuit(); // Admin mode's "Restart now", behind a server switch
    cancelRelaunchRequest();
    expect(takeBack).toHaveBeenCalledOnce();
  });

  it("a restart that happens takes nothing back", () => {
    const takeBack = vi.fn();
    requestRelaunchOnQuit(takeBack);
    relaunchIfRequested(vi.fn());
    cancelRelaunchRequest();
    expect(takeBack).not.toHaveBeenCalled();
  });

  it("a quit that hit the deadline still restarts, before the process exits", () => {
    const calls: string[] = [];
    requestRelaunchOnQuit();
    exitRelaunchingIfRequested(
      () => calls.push("relaunch"),
      () => calls.push("exit"),
    );
    expect(calls).toEqual(["relaunch", "exit"]);
  });

  it("a deadline exit without a request only exits", () => {
    const calls: string[] = [];
    exitRelaunchingIfRequested(
      () => calls.push("relaunch"),
      () => calls.push("exit"),
    );
    expect(calls).toEqual(["exit"]);
  });
});

describe("startAppAgain", () => {
  function fakes(isPackaged: boolean) {
    const unref = vi.fn();
    return {
      app: { isPackaged, relaunch: vi.fn(), releaseSingleInstanceLock: vi.fn() },
      spawn: vi.fn(() => ({ pid: 42, on: vi.fn(), unref })),
      unref,
    };
  }

  it("starts a packaged AppImage again on its own, without the lock the new copy asks for", () => {
    const { app, spawn, unref } = fakes(true);
    startAppAgain(app, ["--x"], "/apps/Kaipu.AppImage", spawn as never);

    expect(spawn).toHaveBeenCalledWith("/apps/Kaipu.AppImage", ["--x"], {
      detached: true,
      stdio: "ignore",
    });
    expect(unref).toHaveBeenCalledOnce();
    expect(app.releaseSingleInstanceLock.mock.invocationCallOrder[0]).toBeLessThan(
      spawn.mock.invocationCallOrder[0]!,
    );
    expect(app.relaunch).not.toHaveBeenCalled();
  });

  it("falls back to Electron's relaunch when the AppImage does not start, and logs why", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { app } = fakes(true);

    // The real spawn: the failure is known on return, the 'error' event follows.
    startAppAgain(app, ["--x"], "/nonexistent/Kaipu.AppImage");

    expect(app.relaunch).toHaveBeenCalledWith({ args: ["--x"] });
    await vi.waitFor(() =>
      expect(error).toHaveBeenCalledWith(
        "app.relaunch.appimage_failed",
        expect.objectContaining({ code: "ENOENT" }),
      ),
    );
    error.mockRestore();
  });

  it("falls back to Electron's relaunch when starting the AppImage throws", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { app } = fakes(true);
    const spawn = vi.fn(() => {
      throw new Error("spawn refused");
    });

    startAppAgain(app, ["--x"], "/apps/Kaipu.AppImage", spawn as never);

    expect(app.relaunch).toHaveBeenCalledWith({ args: ["--x"] });
    error.mockRestore();
  });

  it.each([
    ["no AppImage", true, undefined],
    ["a dev run started from another AppImage", false, "/apps/Editor.AppImage"],
  ])("uses Electron's relaunch with %s", (_what, isPackaged, appImage) => {
    const { app, spawn } = fakes(isPackaged);
    startAppAgain(app, ["--x"], appImage, spawn as never);

    expect(app.relaunch).toHaveBeenCalledWith({ args: ["--x"] });
    expect(spawn).not.toHaveBeenCalled();
  });
});

describe("relaunch wiring in the main process", () => {
  const source = (file: string) => readFileSync(join(__dirname, file), "utf8");

  it("relaunches on will-quit, never in before-quit, where a close guard can still cancel", () => {
    const index = source("index.ts");
    expect(index).toMatch(/app\.on\("will-quit", \(\) => \{\s*relaunchIfRequested\(/);
    expect(index.match(/relaunchIfRequested\(/g)).toHaveLength(1);
  });

  it("every close guard that keeps the app running also drops a pending restart", () => {
    const index = source("index.ts");
    const resets = index.match(/^\s+isQuitting = false;/gm) ?? [];
    const dropped = index.match(/isQuitting = false;\s*cancelRelaunchRequest\(\);/g) ?? [];
    expect(resets.length).toBeGreaterThan(0);
    expect(dropped).toHaveLength(resets.length);
  });

  it("drops a pending restart at all four Cancel answers: two in before-quit, two on close", () => {
    // Recording and export each ask twice: once from before-quit (Cmd+Q, tray Quit), once from
    // the main window's close. A new guard that can say Cancel must be added here as well.
    expect(source("index.ts").match(/\bcancelRelaunchRequest\(\);/g)).toHaveLength(4);
  });

  it("never calls app.relaunch directly, which an AppImage does not survive", () => {
    for (const file of ["index.ts", "app-shutdown.ts"]) {
      expect(source(file)).not.toMatch(/app\.relaunch\(/);
    }
  });

  it("the deadline exit goes through exitRelaunchingIfRequested", () => {
    expect(source("app-shutdown.ts")).toMatch(/exit: \(\) =>\s*exitRelaunchingIfRequested\(/);
  });
});
