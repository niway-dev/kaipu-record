import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { LibraryVideo } from "@renderer/features/library/types";
import { flushForClose, switchFlushers } from "@renderer/features/workspaces/prepare-switch";
import { dismissToast, getToasts } from "@renderer/ui/toast-store";
import { useSweepSession } from "./use-sweep-session";

const OLD = Date.now() - 60 * 24 * 60 * 60 * 1000;

function video(overrides: Partial<LibraryVideo> = {}): LibraryVideo {
  return {
    id: "a",
    assetId: "asset-a",
    kind: "recording",
    title: "A",
    createdAt: OLD,
    durationSeconds: 10,
    fileSizeBytes: 1000,
    cloudSizeBytes: null,
    availability: "local",
    comparison: "same",
    editing: "project-available",
    transfer: { state: "idle" },
    derivedFromAssetId: null,
    sourceVideoAssetId: null,
    sourceTimeSeconds: null,
    editSavedAt: null,
    editExportedSavedAt: null,
    transcribedAt: null,
    favorite: false,
    ...overrides,
  };
}

const realApi = window.electronAPI;

beforeEach(() => {
  window.electronAPI = {
    ...realApi,
    beginSweep: vi.fn(async () => ({ ok: true as const, finalized: 0 })),
    applySweep: vi.fn(async (decisions) => ({
      batchId: "00000000-0000-4000-8000-000000000001",
      applied: decisions.map((decision) => ({ ...decision })),
      failed: [],
    })),
    cancelSweepHashes: vi.fn(async () => {}),
  } as typeof window.electronAPI;
});

afterEach(() => {
  for (const toast of getToasts()) dismissToast(toast.id);
  window.electronAPI = realApi;
});

describe("useSweepSession", () => {
  it("applies an open session through registerSwitchFlush on close, quit or workspace switch", async () => {
    const { result } = renderHook(() => useSweepSession());
    await act(async () => {
      await result.current.open([video()]);
    });
    act(() => {
      result.current.dispatch("trash");
    });
    expect(result.current.state?.items).toEqual([]);

    await act(async () => {
      await flushForClose(switchFlushers());
    });
    expect(window.electronAPI.applySweep).toHaveBeenCalledTimes(1);
    expect(window.electronAPI.applySweep).toHaveBeenCalledWith([
      { assetId: "asset-a", action: "trash" },
    ]);
    expect(result.current.state).toBeNull();
  });

  it("turns Trash decisions into Delete now when Free it now confirms", async () => {
    window.electronAPI.applySweep = vi.fn(async (decisions) => ({
      batchId: "00000000-0000-4000-8000-000000000001",
      applied: decisions.map((decision) => ({ ...decision })),
      failed: [],
    })) as typeof window.electronAPI.applySweep;
    const { result } = renderHook(() => useSweepSession());
    await act(async () => {
      await result.current.open([video(), video({ id: "b", assetId: "asset-b" })]);
    });
    act(() => {
      result.current.dispatch("trash");
      result.current.dispatch("keep");
    });
    await act(async () => {
      await result.current.applyAndClose({ trashAsDeleteNow: true });
    });
    expect(window.electronAPI.applySweep).toHaveBeenCalledWith([
      { assetId: "asset-a", action: "deleteNow" },
      { assetId: "asset-b", action: "keep" },
    ]);
  });

  it("refuses new decisions while an apply is in flight", async () => {
    let resolveApply!: (value: Awaited<ReturnType<typeof window.electronAPI.applySweep>>) => void;
    const applySweep = vi.fn(
      () =>
        new Promise<Awaited<ReturnType<typeof window.electronAPI.applySweep>>>((resolve) => {
          resolveApply = resolve;
        }),
    );
    window.electronAPI.applySweep = applySweep as typeof window.electronAPI.applySweep;
    const { result } = renderHook(() => useSweepSession());
    await act(async () => {
      await result.current.open([video(), video({ id: "b", assetId: "asset-b" })]);
    });
    act(() => {
      result.current.dispatch("trash");
    });
    let applying!: Promise<unknown>;
    act(() => {
      applying = result.current.applyAndClose();
    });
    let moved: unknown;
    act(() => {
      moved = result.current.dispatch("keep");
    });
    expect(moved).toBeNull();
    expect(result.current.state?.items.map((item) => item.assetId)).toEqual(["asset-b"]);
    expect(result.current.state?.history.map((entry) => entry.action)).toEqual(["trash"]);
    await act(async () => {
      resolveApply({
        batchId: "00000000-0000-4000-8000-000000000001",
        applied: [{ assetId: "asset-a", action: "trash" }],
        failed: [],
      });
      await applying;
    });
    expect(result.current.state).toBeNull();
  });
  it("applies an open session and cancels hashes on unmount", async () => {
    const { result, unmount } = renderHook(() => useSweepSession());
    await act(async () => {
      await result.current.open([video()]);
    });
    act(() => {
      result.current.dispatch("trash");
    });
    const sessionId = result.current.sessionId;
    act(() => {
      unmount();
    });
    await vi.waitFor(() =>
      expect(window.electronAPI.applySweep).toHaveBeenCalledWith([
        { assetId: "asset-a", action: "trash" },
      ]),
    );
    expect(window.electronAPI.cancelSweepHashes).toHaveBeenCalledWith(sessionId);
  });

  it("surfaces a failed apply with an error toast on the close or switch flush", async () => {
    window.electronAPI.applySweep = vi.fn(async () => {
      throw new Error("boom");
    }) as typeof window.electronAPI.applySweep;
    const { result } = renderHook(() => useSweepSession());
    await act(async () => {
      await result.current.open([video()]);
    });
    act(() => {
      result.current.dispatch("trash");
    });
    await act(async () => {
      await flushForClose(switchFlushers());
    });
    expect(getToasts().some((toast) => /couldn't apply/i.test(toast.message))).toBe(true);
    act(() => {
      result.current.discard();
    });
  });

  it("refuses open and discard while an apply is in flight", async () => {
    let resolveApply!: (value: Awaited<ReturnType<typeof window.electronAPI.applySweep>>) => void;
    const applySweep = vi.fn(
      () =>
        new Promise<Awaited<ReturnType<typeof window.electronAPI.applySweep>>>((resolve) => {
          resolveApply = resolve;
        }),
    );
    window.electronAPI.applySweep = applySweep as typeof window.electronAPI.applySweep;
    const { result } = renderHook(() => useSweepSession());
    await act(async () => {
      await result.current.open([video(), video({ id: "b", assetId: "asset-b" })]);
    });
    act(() => {
      result.current.dispatch("trash");
    });
    let applying!: Promise<unknown>;
    act(() => {
      applying = result.current.applyAndClose();
    });
    let opened: unknown;
    await act(async () => {
      opened = await result.current.open([video({ id: "c", assetId: "asset-c" })]);
    });
    expect(opened).toEqual({ ok: false, reason: "busy" });
    act(() => {
      result.current.discard();
    });
    expect(result.current.state?.items.map((item) => item.assetId)).toEqual(["asset-b"]);
    expect(window.electronAPI.beginSweep).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveApply({
        batchId: "00000000-0000-4000-8000-000000000001",
        applied: [{ assetId: "asset-a", action: "trash" }],
        failed: [],
      });
      await applying;
    });
    expect(result.current.state).toBeNull();
  });
  it("refuses to overwrite a session with pending decisions, before and after beginSweep", async () => {
    let resolveBegin!: (value: { ok: true; finalized: number }) => void;
    const beginSweep = vi
      .fn()
      .mockResolvedValueOnce({ ok: true as const, finalized: 0 })
      .mockResolvedValueOnce({ ok: true as const, finalized: 0 })
      .mockResolvedValueOnce({ ok: true as const, finalized: 0 })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveBegin = resolve;
          }),
      );
    window.electronAPI.beginSweep = beginSweep as typeof window.electronAPI.beginSweep;
    const { result } = renderHook(() => useSweepSession());
    await act(async () => {
      await result.current.open([video(), video({ id: "b", assetId: "asset-b" })]);
    });
    await act(async () => {
      const replaced = await result.current.open([video({ id: "c", assetId: "asset-c" })]);
      expect(replaced).toEqual({ ok: true, finalized: 0 });
    });
    expect(result.current.state?.items.map((item) => item.assetId)).toEqual(["asset-c"]);
    act(() => {
      result.current.dispatch("trash");
    });
    const before = result.current.sessionId;
    let refused: unknown;
    await act(async () => {
      refused = await result.current.open([video({ id: "d", assetId: "asset-d" })]);
    });
    expect(refused).toEqual({ ok: false, reason: "busy" });
    expect(result.current.sessionId).toBe(before);
    expect(beginSweep).toHaveBeenCalledTimes(2);

    act(() => {
      result.current.discard();
    });
    await act(async () => {
      await result.current.open([video()]);
    });
    expect(result.current.state?.items.map((item) => item.assetId)).toEqual(["asset-a"]);
    let pendingOpen!: Promise<unknown>;
    act(() => {
      pendingOpen = result.current.open([video({ id: "e", assetId: "asset-e" })]);
    });
    act(() => {
      result.current.dispatch("trash");
    });
    await act(async () => {
      resolveBegin({ ok: true, finalized: 0 });
      expect(await pendingOpen).toEqual({ ok: false, reason: "busy" });
    });
    expect(result.current.state?.history.map((entry) => entry.action)).toEqual(["trash"]);
    expect(result.current.state?.items).toEqual([]);
  });

  it("refuses a decision bound to a different assetId than the current card", async () => {
    const { result } = renderHook(() => useSweepSession());
    await act(async () => {
      await result.current.open([video(), video({ id: "b", assetId: "asset-b" })]);
    });
    let refused: unknown;
    act(() => {
      refused = result.current.dispatch("keep", "asset-b");
    });
    expect(refused).toBeNull();
    expect(result.current.state?.items.map((item) => item.assetId)).toEqual(["asset-a", "asset-b"]);
    let moved: unknown;
    act(() => {
      moved = result.current.dispatch("keep", "asset-a");
    });
    expect(moved).not.toBeNull();
    expect(result.current.state?.items.map((item) => item.assetId)).toEqual(["asset-b"]);
  });
});
