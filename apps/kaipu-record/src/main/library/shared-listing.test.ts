import { describe, expect, it, vi } from "vitest";
import { SharedListing } from "./shared-listing";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

describe("SharedListing", () => {
  it("shares one listing between concurrent calls for a synced folder, then lists afresh", async () => {
    const gate = deferred<string[]>();
    const list = vi.fn(() => gate.promise);
    const shared = new SharedListing(() => "/synced");

    const first = shared.run(list);
    const second = shared.run(list);
    expect(list).toHaveBeenCalledTimes(1);
    gate.resolve(["a"]);
    expect(await first).toBe(await second);

    await shared.run(async () => ["b"]);
    const again = vi.fn(async () => ["c"]);
    await shared.run(again);
    expect(again).toHaveBeenCalledTimes(1);
  });

  it("keys by folder: another folder lists on its own", async () => {
    let key = "/one";
    const shared = new SharedListing(() => key);
    const gate = deferred<string[]>();
    const one = vi.fn(() => gate.promise);
    const two = vi.fn(async () => ["x"]);
    const first = shared.run(one);
    key = "/two";
    await shared.run(two);
    expect(two).toHaveBeenCalledTimes(1);
    gate.resolve([]);
    await first;
  });

  it("never shares for a plain folder (no key)", async () => {
    const shared = new SharedListing(() => null);
    const list = vi.fn(async () => []);
    await Promise.all([shared.run(list), shared.run(list)]);
    expect(list).toHaveBeenCalledTimes(2);
  });
});
