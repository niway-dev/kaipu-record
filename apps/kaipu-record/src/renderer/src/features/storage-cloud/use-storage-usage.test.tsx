import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { StorageUsageResult } from "@shared/types/cloud-storage";
import { useStorageUsage } from "./use-storage-usage";

const OK: StorageUsageResult = {
  kind: "ok",
  fetchedAt: 1,
  usage: {
    capacityBytes: 250_000_000,
    usedBytes: 100_000_000,
    reservedBytes: 0,
    availableBytes: 150_000_000,
    pendingUploads: 0,
    uploadsEnabled: true,
    cloudUploads: true,
  },
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("useStorageUsage", () => {
  it("returns null synchronously when the account key changes and drops a late answer", async () => {
    const first = deferred<StorageUsageResult>();
    const second = deferred<StorageUsageResult>();
    window.electronAPI.getStorageUsage = vi
      .fn<() => Promise<StorageUsageResult>>()
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    const { result, rerender } = renderHook(({ account }) => useStorageUsage(account), {
      initialProps: { account: "account-a" },
    });

    rerender({ account: "account-b" });
    expect(result.current.result).toBeNull();
    await waitFor(() => expect(window.electronAPI.getStorageUsage).toHaveBeenCalledTimes(2));

    await act(async () => {
      first.resolve(OK);
      await Promise.resolve();
    });
    expect(result.current.result).toBeNull();

    second.resolve({ kind: "error" });
    await waitFor(() => expect(result.current.result).toEqual({ kind: "error" }));
  });

  it("shows the answer for the first account before any switch", async () => {
    const first = deferred<StorageUsageResult>();
    window.electronAPI.getStorageUsage = vi
      .fn<() => Promise<StorageUsageResult>>()
      .mockImplementationOnce(() => first.promise);
    const { result } = renderHook(() => useStorageUsage("account-a"));
    first.resolve(OK);
    await waitFor(() => expect(result.current.result).toEqual(OK));
  });

  it("clears the previous account's result on sign-out", async () => {
    const first = deferred<StorageUsageResult>();
    window.electronAPI.getStorageUsage = vi
      .fn<() => Promise<StorageUsageResult>>()
      .mockImplementationOnce(() => first.promise);
    const { result, rerender } = renderHook(({ account }) => useStorageUsage(account), {
      initialProps: { account: "account-a" as string | null },
    });
    first.resolve(OK);
    await waitFor(() => expect(result.current.result).toEqual(OK));

    rerender({ account: null });
    expect(result.current.result).toBeNull();
    expect(result.current.refreshing).toBe(false);
  });
});
