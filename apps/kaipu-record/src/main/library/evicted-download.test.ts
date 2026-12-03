import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EvictedDownloads,
  STALL_MS,
  allocatedPercent,
  type DownloadChild,
  type DownloadStatus,
} from "./evicted-download";

class FakeChild extends EventEmitter implements DownloadChild {
  kill = vi.fn((_signal?: NodeJS.Signals) => true);
}

function setup(over: { evicted?: () => boolean } = {}) {
  const children: FakeChild[] = [];
  const events: Array<{ path: string; status: DownloadStatus }> = [];
  let allocated = 0;
  const invalidate = vi.fn();
  const downloads = new EvictedDownloads({
    spawn: () => {
      const child = new FakeChild();
      children.push(child);
      return child;
    },
    sizes: async () => ({ size: 1000, allocated }),
    isEvicted: async () => (over.evicted ? over.evicted() : false),
    invalidate,
    onUpdate: (path, status) => events.push({ path, status }),
  });
  return {
    downloads,
    children,
    events,
    invalidate,
    grow: (bytes: number) => (allocated = bytes),
    last: () => events.at(-1)?.status,
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("allocatedPercent", () => {
  it("is allocated over logical size, held below 100 until the read ends", () => {
    expect(allocatedPercent(250, 1000)).toBe(25);
    expect(allocatedPercent(1000, 1000)).toBe(99);
    expect(allocatedPercent(0, 0)).toBe(0);
  });
});

describe("EvictedDownloads", () => {
  it("reports the percentage from the growing allocated size, polled every second", async () => {
    const t = setup();
    t.downloads.start("/v/a.mp4");
    t.grow(300);
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.last()).toEqual({ state: "downloading", percent: 30 });
  });

  it("reads one file at a time per path", () => {
    const t = setup();
    t.downloads.start("/v/a.mp4");
    t.downloads.start("/v/a.mp4");
    expect(t.children).toHaveLength(1);
    t.downloads.start("/v/b.mp4");
    expect(t.children).toHaveLength(2);
  });

  it("is done when the read ends and the file is no longer dataless, and drops the cached answer", async () => {
    const t = setup();
    t.downloads.start("/v/a.mp4");
    t.children[0]!.emit("exit", 0, null);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.invalidate).toHaveBeenCalledWith("/v/a.mp4");
    expect(t.last()).toEqual({ state: "done" });
  });

  it("is done when the read ends cleanly and the post-check probe throws", async () => {
    const t = setup({
      evicted: () => {
        throw new Error("probe failed");
      },
    });
    t.downloads.start("/v/a.mp4");
    t.children[0]!.emit("exit", 0, null);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.last()).toEqual({ state: "done" });
  });

  it("fails when the read ends but the file is still dataless, or the read errors", async () => {
    const t = setup({ evicted: () => true });
    t.downloads.start("/v/a.mp4");
    t.children[0]!.emit("exit", 0, null);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.last()).toEqual({ state: "failed" });
    t.downloads.start("/v/a.mp4");
    t.children[1]!.emit("exit", 1, null);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.last()).toEqual({ state: "failed" });
    t.downloads.start("/v/a.mp4");
    t.children[2]!.emit("error", new Error("spawn dd ENOENT"));
    await vi.advanceTimersByTimeAsync(0);
    expect(t.last()).toEqual({ state: "failed" });
  });

  it("kills the read with SIGKILL and says stalled when nothing grew for 60 seconds", async () => {
    const t = setup();
    t.downloads.start("/v/a.mp4");
    t.grow(100);
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(STALL_MS - 1000);
    expect(t.children[0]!.kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.children[0]!.kill).toHaveBeenCalledWith("SIGKILL");
    expect(t.last()).toEqual({ state: "stalled" });
    // The killed child's exit changes nothing, and Retry starts a fresh read.
    t.children[0]!.emit("exit", null, "SIGKILL");
    await vi.advanceTimersByTimeAsync(0);
    expect(t.last()).toEqual({ state: "stalled" });
    t.downloads.start("/v/a.mp4");
    expect(t.children).toHaveLength(2);
  });

  it("growth resets the stall clock", async () => {
    const t = setup();
    t.downloads.start("/v/a.mp4");
    for (let i = 1; i <= 100; i++) {
      t.grow(i);
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(t.children[0]!.kill).not.toHaveBeenCalled();
  });

  it("cancel kills the read and reports idle; killAll stops every read without reporting", async () => {
    const t = setup();
    t.downloads.start("/v/a.mp4");
    t.downloads.cancel("/v/a.mp4");
    expect(t.children[0]!.kill).toHaveBeenCalledWith("SIGKILL");
    expect(t.last()).toEqual({ state: "idle" });
    t.downloads.start("/v/b.mp4");
    t.downloads.start("/v/c.mp4");
    const before = t.events.length;
    t.downloads.killAll();
    expect(t.children[1]!.kill).toHaveBeenCalled();
    expect(t.children[2]!.kill).toHaveBeenCalled();
    expect(t.events.length).toBe(before);
  });
});
