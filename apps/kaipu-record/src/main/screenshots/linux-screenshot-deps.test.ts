import { describe, expect, it, vi } from "vitest";
import type { Display } from "electron";
import { linuxWindowsDeps, type CapturedImage, type WindowsDeps } from "./screenshot-capture";
import type { PortalGrab } from "./linux-portal-screenshot";

const image = (width: number, height: number): CapturedImage => ({
  getSize: () => ({ width, height }),
  isEmpty: () => false,
  crop: (rect) => image(rect.width, rect.height),
  toPNG: () => Buffer.alloc(0),
});

const display = (id: number, x: number): Display =>
  ({ id, bounds: { x, y: 0, width: 1000, height: 500 } }) as Display;

const SCREEN = {
  types: ["screen"] as ["screen"],
  thumbnailSize: { width: 1, height: 1 },
};
const WINDOW = {
  types: ["window"] as ["window"],
  thumbnailSize: { width: 1, height: 1 },
};

function setup(wayland: boolean, shot: PortalGrab) {
  const baseSources = [{ display_id: "9", thumbnail: image(10, 10) }];
  const base: WindowsDeps = {
    getSources: vi.fn().mockResolvedValue(baseSources),
    getDisplays: vi.fn().mockResolvedValue([display(1, 0), display(2, 1000)]),
    settle: vi.fn().mockResolvedValue(undefined),
  };
  const grab = vi.fn().mockResolvedValue(shot);
  const decode = vi.fn().mockResolvedValue(image(2000, 500));
  return {
    base,
    baseSources,
    grab,
    decode,
    deps: linuxWindowsDeps(base, wayland, grab, decode),
  };
}

describe("linuxWindowsDeps", () => {
  it("returns no window sources", async () => {
    const t = setup(true, { kind: "captured", png: Buffer.from("x") });
    expect(await t.deps.getSources(WINDOW)).toEqual([]);
    expect(t.grab).not.toHaveBeenCalled();
    expect(t.base.getSources).not.toHaveBeenCalled();
  });

  it("delegates to the base sources outside Wayland", async () => {
    const t = setup(false, { kind: "cancelled" });
    expect(await t.deps.getSources(SCREEN)).toBe(t.baseSources);
    expect(t.grab).not.toHaveBeenCalled();
  });

  it("splits the portal image into one source per display on Wayland", async () => {
    const png = Buffer.from("x");
    const t = setup(true, { kind: "captured", png });
    const sources = await t.deps.getSources(SCREEN);
    expect(t.decode).toHaveBeenCalledWith(png);
    expect(sources.map((s) => s.display_id)).toEqual(["1", "2"]);
    expect(t.base.getSources).not.toHaveBeenCalled();
  });

  it("returns nothing when the user cancels the portal dialog", async () => {
    const t = setup(true, { kind: "cancelled" });
    expect(await t.deps.getSources(SCREEN)).toEqual([]);
    expect(t.base.getSources).not.toHaveBeenCalled();
  });

  it("falls back to the base sources when the portal is unavailable", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const t = setup(true, { kind: "unavailable", reason: "no gdbus" });
    expect(await t.deps.getSources(SCREEN)).toBe(t.baseSources);
    warn.mockRestore();
  });
});
