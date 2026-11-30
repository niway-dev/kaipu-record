import { EventEmitter } from "events";
import { describe, expect, it, vi } from "vitest";
import type { Display, Rectangle } from "electron";
import {
  desktopImageToSources,
  grabDesktopViaPortal,
  isWaylandSession,
  parsePortalResponse,
  type PortalDeps,
} from "./linux-portal-screenshot";
import type { CapturedImage } from "./screenshot-capture";

const line = (token: string, body: string): string =>
  `/org/freedesktop/portal/desktop/request/1_23/${token}: org.freedesktop.portal.Request.Response ${body}`;

describe("parsePortalResponse", () => {
  it("returns the code and uri of this request's response", () => {
    const out = line("kaipu7", "(uint32 0, {'uri': <'file:///home/u/Pictures/Screenshot.png'>})\n");
    expect(parsePortalResponse(out, "kaipu7")).toEqual({
      code: 0,
      uri: "file:///home/u/Pictures/Screenshot.png",
    });
  });

  it("returns a null uri when the response has none", () => {
    expect(parsePortalResponse(line("kaipu7", "(uint32 1, {})\n"), "kaipu7")).toEqual({
      code: 1,
      uri: null,
    });
  });

  it("ignores responses for another token", () => {
    const out = line("other", "(uint32 0, {'uri': <'file:///x.png'>})\n");
    expect(parsePortalResponse(out, "kaipu7")).toBeNull();
  });

  it("returns null while the line is incomplete", () => {
    expect(
      parsePortalResponse(
        "/org/freedesktop/portal/desktop/request/1_23/kaipu7: org.freedesktop.portal.Request.Response (uint",
        "kaipu7",
      ),
    ).toBeNull();
    expect(parsePortalResponse("", "kaipu7")).toBeNull();
  });
});

describe("isWaylandSession", () => {
  it("is true for a wayland session type or a wayland display", () => {
    expect(isWaylandSession({ XDG_SESSION_TYPE: "wayland" })).toBe(true);
    expect(isWaylandSession({ WAYLAND_DISPLAY: "wayland-0" })).toBe(true);
  });

  it("is false on X11 or with no hints", () => {
    expect(isWaylandSession({ XDG_SESSION_TYPE: "x11" })).toBe(false);
    expect(isWaylandSession({})).toBe(false);
  });
});

function fakeImage(width: number, height: number, crops: Rectangle[] = []): CapturedImage {
  return {
    getSize: () => ({ width, height }),
    isEmpty: () => width === 0 || height === 0,
    crop: (rect) => {
      crops.push(rect);
      return fakeImage(rect.width, rect.height);
    },
    toPNG: () => Buffer.alloc(0),
  };
}

const display = (id: number, x: number, y: number, width: number, height: number): Display =>
  ({ id, bounds: { x, y, width, height } }) as Display;

describe("desktopImageToSources", () => {
  it("returns one source for one display at scale 1", () => {
    const crops: Rectangle[] = [];
    const sources = desktopImageToSources(fakeImage(1920, 1080, crops), [
      display(5, 0, 0, 1920, 1080),
    ]);
    expect(sources).toHaveLength(1);
    expect(sources[0]).toMatchObject({ id: "screen:5:0", display_id: "5" });
    expect(crops).toEqual([{ x: 0, y: 0, width: 1920, height: 1080 }]);
  });

  it("doubles the crop rects when the image is 2x physical", () => {
    const crops: Rectangle[] = [];
    const sources = desktopImageToSources(fakeImage(7680, 2160, crops), [
      display(1, 0, 0, 1920, 1080),
      display(2, 1920, 0, 1920, 1080),
    ]);
    expect(sources.map((s) => s.display_id)).toEqual(["1", "2"]);
    expect(crops).toEqual([
      { x: 0, y: 0, width: 3840, height: 2160 },
      { x: 3840, y: 0, width: 3840, height: 2160 },
    ]);
  });

  it("handles a display at a negative x offset", () => {
    const crops: Rectangle[] = [];
    desktopImageToSources(fakeImage(3840, 1080, crops), [
      display(1, -1920, 0, 1920, 1080),
      display(2, 0, 0, 1920, 1080),
    ]);
    expect(crops).toEqual([
      { x: 0, y: 0, width: 1920, height: 1080 },
      { x: 1920, y: 0, width: 1920, height: 1080 },
    ]);
  });

  it("returns nothing for an empty image or no displays", () => {
    expect(desktopImageToSources(fakeImage(0, 0), [display(1, 0, 0, 100, 100)])).toEqual([]);
    expect(desktopImageToSources(fakeImage(100, 100), [])).toEqual([]);
  });
});

class FakeChild extends EventEmitter {
  stdout: EventEmitter | null = new EventEmitter();
  kill = vi.fn();
}

function setup(timeoutMs = 1000) {
  const monitor = new FakeChild();
  const call = new FakeChild();
  const spawn = vi.fn().mockReturnValueOnce(monitor).mockReturnValueOnce(call);
  const deps = {
    spawn,
    readFile: vi.fn().mockResolvedValue(Buffer.from("png")),
    remove: vi.fn().mockResolvedValue(undefined),
    token: () => "TOKEN",
    timeoutMs,
  };
  return {
    monitor,
    call,
    spawn,
    deps,
    run: () => grabDesktopViaPortal(deps as unknown as PortalDeps),
  };
}

const respond = (code: number, uri?: string): Buffer =>
  Buffer.from(line("TOKEN", `(uint32 ${code}, {${uri ? `'uri': <'${uri}'>` : ""}})\n`));

describe("grabDesktopViaPortal", () => {
  it("makes the portal call after the monitor prints its header", () => {
    const t = setup();
    void t.run();
    expect(t.spawn).toHaveBeenCalledTimes(1);
    t.monitor.stdout!.emit("data", Buffer.from("Monitoring signals...\n"));
    expect(t.spawn).toHaveBeenCalledTimes(2);
    const args = t.spawn.mock.calls[1]![1] as string[];
    expect(args.join(" ")).toContain("'handle_token': <'TOKEN'>");
  });

  it("reads and removes the screenshot file on success", async () => {
    const t = setup();
    const result = t.run();
    t.monitor.stdout!.emit("data", Buffer.from("header\n"));
    t.monitor.stdout!.emit("data", respond(0, "file:///home/u/Pictures/My%20Shot.png"));
    expect(await result).toEqual({ kind: "captured", png: Buffer.from("png") });
    expect(t.deps.readFile).toHaveBeenCalledWith("/home/u/Pictures/My Shot.png");
    expect(t.deps.remove).toHaveBeenCalledWith("/home/u/Pictures/My Shot.png");
    expect(t.monitor.kill).toHaveBeenCalled();
  });

  it("reports cancelled when the user dismisses the dialog", async () => {
    const t = setup();
    const result = t.run();
    t.monitor.stdout!.emit("data", Buffer.from("header\n"));
    t.monitor.stdout!.emit("data", respond(1));
    expect(await result).toEqual({ kind: "cancelled" });
    expect(t.deps.readFile).not.toHaveBeenCalled();
  });

  it("reports unavailable when gdbus cannot start", async () => {
    const t = setup();
    const result = t.run();
    t.monitor.emit("error", new Error("spawn gdbus ENOENT"));
    expect(await result).toEqual({
      kind: "unavailable",
      reason: "spawn gdbus ENOENT",
    });
  });

  it("reports unavailable when the portal call fails", async () => {
    const t = setup();
    const result = t.run();
    t.monitor.stdout!.emit("data", Buffer.from("header\n"));
    t.call.emit("exit", 1);
    expect(await result).toEqual({
      kind: "unavailable",
      reason: "portal call exited 1",
    });
  });

  it("reports unavailable when the portal never answers", async () => {
    const t = setup(10);
    expect(await t.run()).toEqual({
      kind: "unavailable",
      reason: "portal timed out",
    });
    expect(t.monitor.kill).toHaveBeenCalled();
  });
});
