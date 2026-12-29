import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TrashRestoreOutcome } from "@shared/types/library-trash";
import { VAULT_MAINTENANCE_MARKER } from "@shared/types/library-storage";
import { reportError } from "@renderer/features/analytics";
import { dismissToast, getToasts } from "@renderer/ui/toast-store";
import { useTrashActions } from "./use-trash-actions";

vi.mock("@renderer/features/analytics", () => ({ reportError: vi.fn() }));

const TRASH_ENTRY = "33333333-3333-4333-8333-333333333333";
const MAINTENANCE = `refused: ${VAULT_MAINTENANCE_MARKER}`;
const REFUSAL = "Kaipu is fixing your files. Try again in a moment.";
const OTHER_WORKSPACE = "“A” is in the other workspace's Trash. Switch back to restore it.";

const original = { ...window.electronAPI };
const originalWorkspaces = { ...window.electronAPI.workspaces };

beforeEach(() => {
  window.electronAPI.workspaces.activeId = vi.fn(() => "ws-a");
  window.electronAPI.trashLocalRecordings = vi.fn(async (refs) =>
    refs.map((ref) => ({
      id: ref.id,
      assetId: ref.assetId,
      ok: true as const,
      entryId: TRASH_ENTRY,
    })),
  );
  window.electronAPI.restoreTrashEntries = vi.fn(async (entryIds) =>
    entryIds.map((entryId) => ({ entryId, ok: true as const, id: "a", assetId: "asset-a" })),
  );
  window.electronAPI.deleteTrashEntry = vi.fn(async () => ({ ok: true as const }));
  window.electronAPI.emptyTrash = vi.fn(async () => ({ deleted: 1, skipped: 0 }));
  vi.mocked(reportError).mockClear();
});

afterEach(() => {
  Object.assign(window.electronAPI, original);
  Object.assign(window.electronAPI.workspaces, originalWorkspaces);
  for (const toast of getToasts()) dismissToast(toast.id);
});

const messages = (): string[] => getToasts().map((toast) => toast.message);

describe("useTrashActions", () => {
  it("Undo after a workspace switch points at the other workspace's Trash", async () => {
    const { result } = renderHook(() => useTrashActions());
    await act(async () => {
      await result.current.moveToTrash([{ id: "a", assetId: "asset-a", title: "A" }]);
    });
    const undo = getToasts().find((toast) => toast.action?.label === "Undo");
    expect(undo).toBeDefined();

    window.electronAPI.workspaces.activeId = vi.fn(() => "ws-b");
    await act(async () => {
      undo!.action!.onClick();
    });

    expect(window.electronAPI.restoreTrashEntries).not.toHaveBeenCalled();
    expect(messages()).toContain(OTHER_WORKSPACE);
  });

  it("a restore that lands after a workspace switch points at the other workspace's Trash", async () => {
    let resolveRestore!: (outcomes: TrashRestoreOutcome[]) => void;
    window.electronAPI.restoreTrashEntries = vi.fn(
      () =>
        new Promise<TrashRestoreOutcome[]>((resolve) => {
          resolveRestore = resolve;
        }),
    );
    const { result } = renderHook(() => useTrashActions());
    let pending!: Promise<TrashRestoreOutcome[]>;
    act(() => {
      pending = result.current.restoreEntries([{ entryId: TRASH_ENTRY, title: "A" }]);
    });

    window.electronAPI.workspaces.activeId = vi.fn(() => "ws-b");
    await act(async () => {
      resolveRestore([{ entryId: TRASH_ENTRY, ok: false, reason: "not-found" }]);
      await pending;
    });

    expect(messages()).toContain(OTHER_WORKSPACE);
    expect(messages().some((message) => /no longer in the Trash/i.test(message))).toBe(false);
  });

  it("shows the refusal toast when Undo's restore is refused", async () => {
    const { result } = renderHook(() => useTrashActions());
    await act(async () => {
      await result.current.moveToTrash([{ id: "a", assetId: "asset-a", title: "A" }]);
    });
    window.electronAPI.restoreTrashEntries = vi.fn(async () => {
      throw new Error(MAINTENANCE);
    });
    const undo = getToasts().find((toast) => toast.action?.label === "Undo");
    await act(async () => {
      undo!.action!.onClick();
    });
    await waitFor(() => expect(messages()).toContain(REFUSAL));
    expect(reportError).not.toHaveBeenCalled();
  });

  it("shows the refusal toast for a refused restore, delete entry and empty Trash", async () => {
    const { result } = renderHook(() => useTrashActions());
    const refuse = async (): Promise<never> => {
      throw new Error(MAINTENANCE);
    };

    window.electronAPI.restoreTrashEntries = vi.fn(refuse);
    await act(async () => {
      await result.current.restoreEntries([{ entryId: TRASH_ENTRY, title: "A" }]);
    });
    expect(messages()).toContain(REFUSAL);
    for (const toast of getToasts()) dismissToast(toast.id);

    window.electronAPI.deleteTrashEntry = vi.fn(refuse);
    await act(async () => {
      await result.current.deleteEntry({ entryId: TRASH_ENTRY, title: "A" });
    });
    expect(messages()).toContain(REFUSAL);
    for (const toast of getToasts()) dismissToast(toast.id);

    window.electronAPI.emptyTrash = vi.fn(refuse);
    await act(async () => {
      await result.current.emptyTrash();
    });
    expect(messages()).toContain(REFUSAL);
    expect(reportError).not.toHaveBeenCalled();
  });
});
