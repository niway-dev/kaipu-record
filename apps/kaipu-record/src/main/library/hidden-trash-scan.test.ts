import { describe, expect, it, vi } from "vitest";
import { HiddenTrashScanTracker } from "./hidden-trash-scan";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const folder = { id: "ws-1", path: "/tmp/ws-1" };

describe("HiddenTrashScanTracker", () => {
  it("fills the cache when a late scan finishes, reuses the in-flight scan and broadcasts a changed result", async () => {
    const first = deferred<ReadonlySet<string> | null>();
    const second = deferred<ReadonlySet<string> | null>();
    const scanFolder = vi
      .fn<(folder: { id: string; path: string }) => Promise<ReadonlySet<string> | null>>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const onChanged = vi.fn();
    const tracker = new HiddenTrashScanTracker({ scanFolder, timeoutMs: 15, onChanged });

    expect(await tracker.hiddenIdsForFolder(folder)).toEqual(new Set());
    expect(scanFolder).toHaveBeenCalledTimes(1);
    expect(await tracker.hiddenIdsForFolder(folder)).toEqual(new Set());
    expect(scanFolder).toHaveBeenCalledTimes(1);

    first.resolve(new Set(["asset-a"]));
    await first.promise;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onChanged).toHaveBeenCalledTimes(1);

    expect(await tracker.hiddenIdsForFolder(folder)).toEqual(new Set(["asset-a"]));
    expect(scanFolder).toHaveBeenCalledTimes(2);
    expect(await tracker.hiddenIdsForFolder(folder)).toEqual(new Set(["asset-a"]));
    expect(scanFolder).toHaveBeenCalledTimes(2);

    second.resolve(new Set<string>());
    await second.promise;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onChanged).toHaveBeenCalledTimes(2);
  });

  it("does not broadcast a scan that completes within the deadline", async () => {
    const scanFolder = vi.fn(async () => new Set(["asset-a"]));
    const onChanged = vi.fn();
    const tracker = new HiddenTrashScanTracker({ scanFolder, timeoutMs: 50, onChanged });
    expect(await tracker.hiddenIdsForFolder(folder)).toEqual(new Set(["asset-a"]));
    expect(onChanged).not.toHaveBeenCalled();
  });
});
