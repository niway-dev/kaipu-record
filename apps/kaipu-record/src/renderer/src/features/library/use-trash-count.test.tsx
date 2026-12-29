import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TrashEntry } from "@shared/types/library-trash";
import { useTrashCount } from "./use-trash-count";

const originalListTrash = window.electronAPI.listTrash;
const originalOnLibraryChanged = window.electronAPI.onLibraryChanged;
const originalWorkspaces = { ...window.electronAPI.workspaces };

afterEach(() => {
  window.electronAPI.listTrash = originalListTrash;
  window.electronAPI.onLibraryChanged = originalOnLibraryChanged;
  Object.assign(window.electronAPI.workspaces, originalWorkspaces);
});

const entries = (count: number): TrashEntry[] =>
  Array.from({ length: count }, (_, index) => ({ entryId: `e-${index}` }) as TrashEntry);

describe("useTrashCount", () => {
  it("ignores out-of-order listTrash replies", async () => {
    let libraryChanged: (() => void) | null = null;
    window.electronAPI.onLibraryChanged = (listener) => {
      libraryChanged = listener;
      return () => {};
    };
    const resolvers: Array<(value: TrashEntry[]) => void> = [];
    window.electronAPI.listTrash = vi.fn(
      () => new Promise<TrashEntry[]>((resolve) => resolvers.push(resolve)),
    );
    const { result } = renderHook(() => useTrashCount());
    await waitFor(() => expect(resolvers).toHaveLength(1));

    act(() => libraryChanged?.());
    expect(resolvers).toHaveLength(2);
    await act(async () => resolvers[1]!(entries(1)));
    expect(result.current).toBe(1);
    await act(async () => resolvers[0]!(entries(5)));
    expect(result.current).toBe(1);
  });

  it("clears the old count immediately on a workspace switch and keeps it cleared if the new list fails", async () => {
    let workspaceChanged: ((state: { activeId: string }) => void) | null = null;
    window.electronAPI.workspaces.activeId = () => "ws-a";
    window.electronAPI.workspaces.onChanged = ((
      listener: (state: { activeId: string }) => void,
    ) => {
      workspaceChanged = listener;
      return () => {};
    }) as never;
    let rejectNext!: (error: Error) => void;
    window.electronAPI.listTrash = vi.fn(async () => entries(2));
    const { result } = renderHook(() => useTrashCount());
    await waitFor(() => expect(result.current).toBe(2));

    window.electronAPI.listTrash = vi.fn(
      () =>
        new Promise<TrashEntry[]>((_resolve, reject) => {
          rejectNext = reject;
        }),
    );
    act(() => workspaceChanged?.({ activeId: "ws-b" }));
    expect(result.current).toBe(0);
    await act(async () => rejectNext(new Error("EACCES")));
    expect(result.current).toBe(0);
  });
});
