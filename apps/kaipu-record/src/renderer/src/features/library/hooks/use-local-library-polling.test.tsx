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
    renderHook(() => useLocalLibrary({ poll: true }));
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

  it("does not poll in a page that did not ask for it (detail, editor, export)", async () => {
    renderHook(() => useLocalLibrary());
    await flush();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LIBRARY_POLL_INTERVAL_MS * 3);
    });
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await flush();
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("does not poll when the gate is off", async () => {
    gate.on = false;
    renderHook(() => useLocalLibrary({ poll: true }));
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
    renderHook(() => useLocalLibrary({ poll: true }));
    await flush();
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await flush();
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("never overlaps polls, shows 'checking' while stalled, and abandons a poll after 60 seconds", async () => {
    list.mockImplementation(() => new Promise(() => {})); // the provider stalls
    const { result } = renderHook(() => useLocalLibrary({ poll: true }));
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
    // The poll began at t=15 s and is abandoned at the first tick at or past t=75 s (60 s on).
    // We are at t=45 s. At t=74.999 s nothing has changed: still one call.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LIBRARY_POLL_ABANDON_MS / 2 - 1);
    });
    expect(list).toHaveBeenCalledTimes(1);
    // One more millisecond reaches t=75 s: the tick abandons the poll and starts a fresh one.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("drops the late result of an abandoned poll", async () => {
    const stale = { ...empty, items: [], catalogVerifiedAt: 111 };
    const fresh = { ...empty, catalogVerifiedAt: 222 };
    const { result } = renderHook(() => useLocalLibrary({ poll: true }));
    await flush();
    let releaseStale!: () => void;
    list.mockImplementationOnce(() => new Promise((r) => (releaseStale = () => r(stale))));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LIBRARY_POLL_INTERVAL_MS);
    });
    list.mockImplementation(async () => fresh);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LIBRARY_POLL_ABANDON_MS);
    });
    expect(result.current.catalogVerifiedAt).toBe(222);
    await act(async () => {
      releaseStale();
      await Promise.resolve();
    });
    expect(result.current.catalogVerifiedAt).toBe(222);
  });

  it("skips poll ticks while the window is hidden, and focus still polls", async () => {
    renderHook(() => useLocalLibrary({ poll: true }));
    await flush();
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LIBRARY_POLL_INTERVAL_MS * 3);
    });
    expect(list).toHaveBeenCalledTimes(1);
    hidden.mockReturnValue(false);
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await flush();
    expect(list).toHaveBeenCalledTimes(2);
    hidden.mockRestore();
  });

  it("does not spin the header refresh indicator for a quiet poll", async () => {
    const { result } = renderHook(() => useLocalLibrary({ poll: true }));
    await flush();
    let release!: () => void;
    list.mockImplementationOnce(() => new Promise((r) => (release = () => r(empty))));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LIBRARY_POLL_INTERVAL_MS);
    });
    expect(result.current.isRefreshing).toBe(false);
    await act(async () => {
      release();
      await Promise.resolve();
    });
  });

  it("a manual refresh ends its indicator even while an abandoned poll never resolves", async () => {
    const { result } = renderHook(() => useLocalLibrary({ poll: true }));
    await flush();
    list.mockImplementationOnce(() => new Promise(() => {}));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LIBRARY_POLL_INTERVAL_MS);
    });
    list.mockImplementation(async () => empty);
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.isRefreshing).toBe(false);
  });

  it("a manual refresh superseded by a hung quiet poll releases isRefreshing once its own call settles", async () => {
    const { result } = renderHook(() => useLocalLibrary({ poll: true }));
    await flush();
    let releaseManual!: () => void;
    list.mockImplementationOnce(
      () =>
        new Promise((r) => {
          releaseManual = () => r(empty);
        }),
    );
    // Next call (the quiet poll) hangs forever.
    list.mockImplementationOnce(() => new Promise(() => {}));
    act(() => {
      void result.current.refresh();
    });
    expect(result.current.isRefreshing).toBe(true);
    // Quiet poll starts while the manual refresh is still in flight, superseding it.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LIBRARY_POLL_INTERVAL_MS);
    });
    // Manual refresh resolves and yields to the hung poll: spinner must clear anyway.
    await act(async () => {
      releaseManual();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.isRefreshing).toBe(false);
  });

  it("a quiet poll that fails while the first list is pending does not replace it with an empty page", async () => {
    let releaseFirst!: () => void;
    list.mockReset();
    list.mockImplementationOnce(
      () =>
        new Promise((r) => {
          releaseFirst = () => r({ ...empty, catalogVerifiedAt: 7 });
        }),
    );
    list.mockImplementation(async () => ({ ...empty, vaultError: "offline" }));
    const { result } = renderHook(() => useLocalLibrary({ poll: true }));
    await flush();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LIBRARY_POLL_INTERVAL_MS);
    });
    expect(list).toHaveBeenCalledTimes(2);
    expect(result.current.isLoading).toBe(true);
    await act(async () => {
      releaseFirst();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.isLoading).toBe(false);
    expect(result.current.catalogVerifiedAt).toBe(7);
  });

  it("clears 'checking' when the poll ends", async () => {
    const { result } = renderHook(() => useLocalLibrary({ poll: true }));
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
