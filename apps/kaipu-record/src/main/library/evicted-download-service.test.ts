import { describe, expect, it, vi } from "vitest";
import { EvictedDownloadService } from "./evicted-download-service";
import type { DownloadChild } from "./evicted-download";
import type { EvictedDownloadEvent } from "@shared/types/library-storage";
import { EventEmitter } from "node:events";

function setup(over: { synced?: boolean; file?: string | null; evicted?: boolean } = {}) {
  const events: EvictedDownloadEvent[] = [];
  const children: (EventEmitter & { kill: ReturnType<typeof vi.fn> })[] = [];
  const spawn = vi.fn((_path: string): DownloadChild => {
    const child = Object.assign(new EventEmitter(), { kill: vi.fn(() => true) });
    children.push(child);
    return child as unknown as DownloadChild;
  });
  const changed = vi.fn();
  const invalidate = vi.fn();
  let evicted = over.evicted ?? true;
  const resolveFile = vi.fn(async () => (over.file === undefined ? "/vault/a.mp4" : over.file));
  const service = new EvictedDownloadService({
    synced: () => over.synced ?? true,
    resolveFile,
    isEvicted: async () => evicted,
    invalidate,
    spawn,
    sizes: async () => ({ size: 100, allocated: 10 }),
    publish: (event) => events.push(event),
    changed,
  });
  return {
    service,
    events,
    children,
    spawn,
    resolveFile,
    changed,
    invalidate,
    setLocal: () => (evicted = false),
  };
}

describe("EvictedDownloadService", () => {
  it("reads the file of an evicted item and publishes progress under the item's id", async () => {
    const t = setup();
    await t.service.start("a");
    expect(t.spawn).toHaveBeenCalledWith("/vault/a.mp4");
    expect(t.events.at(-1)).toEqual({ id: "a", status: { state: "downloading", percent: 0 } });
  });

  it("refuses a plain workspace, an unknown item, and does not read a file that is already local", async () => {
    const plain = setup({ synced: false });
    await expect(plain.service.start("a")).rejects.toThrow();
    expect(plain.spawn).not.toHaveBeenCalled();
    const unknown = setup({ file: null });
    await expect(unknown.service.start("a")).rejects.toThrow();
    expect(unknown.spawn).not.toHaveBeenCalled();
    const local = setup({ evicted: false });
    await local.service.start("a");
    expect(local.spawn).not.toHaveBeenCalled();
    expect(local.events.at(-1)).toEqual({ id: "a", status: { state: "done" } });
    expect(local.changed).toHaveBeenCalled();
  });

  it("re-lists the library when the download finishes", async () => {
    const t = setup();
    await t.service.start("a");
    t.setLocal();
    t.children[0]!.emit("exit", 0, null);
    await vi.waitFor(() => expect(t.changed).toHaveBeenCalled());
    expect(t.events.at(-1)).toEqual({ id: "a", status: { state: "done" } });
    expect(t.invalidate).toHaveBeenCalledWith("/vault/a.mp4");
  });

  it("status answers a window that opened mid-download with the read's current state without resolving files", async () => {
    const t = setup();
    expect(await t.service.status("a")).toEqual({ state: "idle" });
    expect(t.resolveFile).not.toHaveBeenCalled();
    await t.service.start("a");
    t.resolveFile.mockClear();
    expect(await t.service.status("a")).toEqual({ state: "downloading", percent: 0 });
    expect(t.resolveFile).not.toHaveBeenCalled();
    await t.service.cancel("a");
    expect(await t.service.status("a")).toEqual({ state: "idle" });
  });

  it("cancel kills the read; killAll kills it silently", async () => {
    const t = setup();
    await t.service.start("a");
    await t.service.cancel("a");
    expect(t.children[0]!.kill).toHaveBeenCalledWith("SIGKILL");
    await t.service.start("a");
    t.service.killAll();
    expect(t.children[1]!.kill).toHaveBeenCalled();
  });

  it("killAll with notify tells each running item to go back to idle, for a workspace switch", async () => {
    const t = setup();
    await t.service.start("a");
    const before = t.events.length;
    t.service.killAll({ notify: true });
    expect(t.children[0]!.kill).toHaveBeenCalled();
    expect(t.events.slice(before)).toEqual([{ id: "a", status: { state: "idle" } }]);
  });

  it("aborts a start that is awaiting isEvicted when a workspace switch calls killAll", async () => {
    let releaseEvicted!: (evicted: boolean) => void;
    const spawn = vi.fn();
    const publish = vi.fn();
    const changed = vi.fn();
    const service = new EvictedDownloadService({
      synced: () => true,
      resolveFile: async () => "/vault/a.mp4",
      isEvicted: () => new Promise<boolean>((resolve) => (releaseEvicted = resolve)),
      invalidate: vi.fn(),
      spawn: spawn as unknown as (path: string) => DownloadChild,
      sizes: async () => ({ size: 100, allocated: 10 }),
      publish,
      changed,
    });
    const pending = service.start("a");
    await Promise.resolve();
    service.killAll({ notify: true });
    releaseEvicted(true);
    await pending;
    expect(spawn).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
  });
});
