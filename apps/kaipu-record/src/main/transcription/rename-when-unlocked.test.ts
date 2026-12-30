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
