import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import {
  LIBRARY_POLL_INTERVAL_MS,
  LIBRARY_POLL_ABANDON_MS,
  useLocalLibrary,
} from "./use-local-library";

const gate = vi.hoisted(() => ({ on: true }));
vi.mock("@renderer/features/analytics", () => ({ reportError: vi.fn() }));
vi.mock("@renderer/features/workspaces/synced-library", () => ({
  useSyncedLibrary: () => gate.on,
}));

const empty = { items: [], vaultError: null, catalogVerifiedAt: null };

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("useLocalLibrary polling (synced workspace)", () => {
  let list: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    vi.useFakeTimers();
    gate.on = true;
    list = vi.fn(async () => empty);
    window.electronAPI.listLibraryItems = list as never;
    window.electronAPI.onLibraryChanged = () => () => {};
    window.electronAPI.refreshCloudCatalog = vi.fn(async () => ({
      ok: true as const,
      verifiedAt: 1,
      changed: false,
    })) as never;
  });
  afterEach(() => vi.useRealTimers());

  it("re-lists every 15 seconds", async () => {
    renderHook(() => useLocalLibrary());
    await flush();
    expect(list).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LIBRARY_POLL_INTERVAL_MS);
    });
    expect(list).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LIBRARY_POLL_INTERVAL_MS);
    });
    expect(list).toHaveBeenCalledTimes(3);
  });

  it("does not poll when the gate is off", async () => {
    gate.on = false;
    renderHook(() => useLocalLibrary());
    await flush();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LIBRARY_POLL_INTERVAL_MS * 3);
    });
    expect(list).toHaveBeenCalledTimes(1);
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await flush();
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("starts a poll on focus when none is running", async () => {
    renderHook(() => useLocalLibrary());
    await flush();
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await flush();
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("never overlaps polls, shows 'checking' while stalled, and abandons a poll after 60 seconds", async () => {
    list.mockImplementation(() => new Promise(() => {})); // the provider stalls
    const { result } = renderHook(() => useLocalLibrary());
    await flush();
    list.mockClear();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LIBRARY_POLL_INTERVAL_MS);
    });
    expect(list).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LIBRARY_POLL_INTERVAL_MS * 2);
    });
    expect(list).toHaveBeenCalledTimes(1); // ticks skipped while the poll runs
    expect(result.current.isCheckingFolder).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LIBRARY_POLL_ABANDON_MS);
    });
    expect(list.mock.calls.length).toBeGreaterThan(1); // abandoned, a fresh one ran
  });

  it("clears 'checking' when the poll ends", async () => {
    const { result } = renderHook(() => useLocalLibrary());
    await flush();
    let release!: () => void;
    list.mockImplementationOnce(() => new Promise((r) => (release = () => r(empty))));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LIBRARY_POLL_INTERVAL_MS + 6_000);
    });
    expect(result.current.isCheckingFolder).toBe(true);
    await act(async () => {
      release();
      await Promise.resolve();
    });
    expect(result.current.isCheckingFolder).toBe(false);
  });
});
