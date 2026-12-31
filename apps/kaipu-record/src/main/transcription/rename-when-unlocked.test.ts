import { describe, expect, it, vi } from "vitest";
import { renameWhenUnlocked } from "./rename-when-unlocked";

const failure = (code: string) => Object.assign(new Error(code), { code });
const delaysMs = [0, 0];

describe("renameWhenUnlocked", () => {
  it("waits out a lock on Windows", async () => {
    const renameImpl = vi
      .fn<(from: string, to: string) => Promise<void>>()
      .mockRejectedValueOnce(failure("EPERM"))
      .mockRejectedValueOnce(failure("EBUSY"))
      .mockResolvedValue();
    await renameWhenUnlocked("a", "b", { platform: "win32", renameImpl, delaysMs });
    expect(renameImpl).toHaveBeenCalledTimes(3);
  });

  it("gives up with the last error when the lock stays", async () => {
    const renameImpl = vi.fn(async () => Promise.reject(failure("EPERM")));
    await expect(
      renameWhenUnlocked("a", "b", { platform: "win32", renameImpl, delaysMs }),
    ).rejects.toMatchObject({ code: "EPERM" });
    expect(renameImpl).toHaveBeenCalledTimes(3);
  });

  it("stops waiting when it is cancelled, without another attempt", async () => {
    const controller = new AbortController();
    const renameImpl = vi.fn(async () => {
      queueMicrotask(() => controller.abort());
      throw failure("EBUSY");
    });
    await expect(
      renameWhenUnlocked("a", "b", {
        platform: "win32",
        renameImpl,
        delaysMs: [60_000],
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(renameImpl).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["win32", "ENOENT"],
    ["linux", "EPERM"],
  ] as const)("does not retry on %s after %s", async (platform, code) => {
    const renameImpl = vi.fn(async () => Promise.reject(failure(code)));
    await expect(
      renameWhenUnlocked("a", "b", { platform, renameImpl, delaysMs }),
    ).rejects.toMatchObject({ code });
    expect(renameImpl).toHaveBeenCalledTimes(1);
  });
});
