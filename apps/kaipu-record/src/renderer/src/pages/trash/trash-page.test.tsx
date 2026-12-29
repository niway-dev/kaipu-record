import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TrashEntry, TrashRestoreOutcome } from "@shared/types/library-trash";
import { dismissToast, getToasts } from "@renderer/ui/toast-store";
import { TrashPage } from "./trash-page";

const DAY_MS = 24 * 60 * 60 * 1000;

function entry(over: Partial<TrashEntry> = {}): TrashEntry {
  const base = Date.now();
  return {
    entryId: "11111111-1111-4111-8111-111111111111",
    assetId: "asset-1",
    originalId: "Old walkthrough",
    title: "Old walkthrough",
    mediaKind: "recording",
    bytes: 2_000_000,
    trashedAt: base - 2 * DAY_MS,
    expiresAt: base + 28 * DAY_MS,
    ...over,
  };
}

const original = { ...window.electronAPI };
let entries: TrashEntry[];

beforeEach(() => {
  entries = [
    entry(),
    entry({
      entryId: "22222222-2222-4222-8222-222222222222",
      assetId: "asset-2",
      originalId: "Old dashboard",
      title: "Old dashboard",
      mediaKind: "screenshot",
      bytes: 1_000_000,
      trashedAt: Date.now() - 10 * DAY_MS,
      expiresAt: Date.now() + 20 * DAY_MS,
    }),
  ];
  window.electronAPI.listTrash = vi.fn(async () => entries);
  window.electronAPI.restoreTrashEntries = vi.fn(async () => []);
  window.electronAPI.deleteTrashEntry = vi.fn(async () => ({ ok: true as const }));
  window.electronAPI.emptyTrash = vi.fn(async () => ({ deleted: entries.length, skipped: 0 }));
});

afterEach(() => {
  Object.assign(window.electronAPI, original);
  for (const toast of getToasts()) dismissToast(toast.id);
});

describe("TrashPage", () => {
  it("lists trashed items with thumbnail, name, size, days left and the header total", async () => {
    render(<TrashPage />);
    expect(await screen.findByText("Old walkthrough")).toBeInTheDocument();
    expect(screen.getByText("Old dashboard")).toBeInTheDocument();
    expect(screen.getByText("Deleted in 28 days")).toBeInTheDocument();
    expect(screen.getByText("Deleted in 20 days")).toBeInTheDocument();
    expect(screen.getByText("Recording · 2.0 MB")).toBeInTheDocument();
    expect(screen.getByText(/2 items in Trash/)).toBeInTheDocument();
    expect(screen.getByText(/3\.0 MB will be freed as these items expire\./)).toBeInTheDocument();
    const image = document.querySelector("img");
    expect(image?.getAttribute("src")).toBe(
      "kaipu-media://trash-thumb/11111111-1111-4111-8111-111111111111",
    );
  });

  it("shows the empty state with no items and no Empty Trash button", async () => {
    entries = [];
    render(<TrashPage />);
    expect(await screen.findByText("The Trash is empty")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Empty Trash" })).toBeNull();
  });

  it("shows a loading state before the first list lands", async () => {
    window.electronAPI.listTrash = vi.fn(() => new Promise<TrashEntry[]>(() => {}));
    render(<TrashPage />);
    expect(screen.getByText("Loading the Trash…")).toBeInTheDocument();
  });

  it("shows an error state and retries the list", async () => {
    window.electronAPI.listTrash = vi
      .fn<() => Promise<TrashEntry[]>>()
      .mockRejectedValueOnce(new Error("EACCES"))
      .mockResolvedValueOnce([entry()]);
    render(<TrashPage />);
    expect(await screen.findByText("Couldn't read the Trash")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Old walkthrough")).toBeInTheDocument();
  });

  it("restores an item and says it is back in the Library", async () => {
    const restored: TrashRestoreOutcome = {
      entryId: entries[0]!.entryId,
      ok: true,
      id: "Old walkthrough",
      assetId: entries[0]!.assetId,
      renamed: false,
    };
    window.electronAPI.restoreTrashEntries = vi.fn(async () => [restored]);
    render(<TrashPage />);
    fireEvent.click((await screen.findAllByRole("button", { name: "Restore" }))[0]!);
    await waitFor(() =>
      expect(window.electronAPI.restoreTrashEntries).toHaveBeenCalledWith([
        "11111111-1111-4111-8111-111111111111",
      ]),
    );
    expect(getToasts().map((toast) => toast.message)).toContain(
      "“Old walkthrough” is back in your Library.",
    );
  });

  it.each<[string, TrashRestoreOutcome, RegExp]>([
    [
      "a taken name",
      {
        entryId: "11111111-1111-4111-8111-111111111111",
        ok: true,
        id: "Old walkthrough (2)",
        renamed: true,
      },
      /as “Old walkthrough \(2\)” because its old file name was taken/,
    ],
    [
      "already live",
      {
        entryId: "11111111-1111-4111-8111-111111111111",
        ok: false,
        reason: "already-live",
      },
      /It's already in your Library, so nothing was restored\./,
    ],
    [
      "evicted",
      {
        entryId: "11111111-1111-4111-8111-111111111111",
        ok: false,
        reason: "evicted",
      },
      /Some of its files are only in the cloud\. Download them, then try again\./,
    ],
    [
      "failed",
      { entryId: "11111111-1111-4111-8111-111111111111", ok: false, reason: "failed" },
      /Kaipu couldn't restore it\. Nothing was moved; try again\./,
    ],
  ])("explains %s restore results in plain words", async (_name, outcome, expected) => {
    window.electronAPI.restoreTrashEntries = vi.fn(async () => [outcome]);
    render(<TrashPage />);
    fireEvent.click((await screen.findAllByRole("button", { name: "Restore" }))[0]!);
    await waitFor(() =>
      expect(getToasts().some((toast) => expected.test(toast.message))).toBe(true),
    );
  });

  it("asks before Delete now and only then deletes the entry", async () => {
    render(<TrashPage />);
    await screen.findByText("Old walkthrough");
    fireEvent.click(screen.getAllByRole("button", { name: "Delete now" })[0]!);
    expect(window.electronAPI.deleteTrashEntry).not.toHaveBeenCalled();
    const dialog = screen.getByRole("alertdialog");
    expect(
      within(dialog).getByRole("heading", { name: "Delete permanently?" }),
    ).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete now" }));
    await waitFor(() =>
      expect(window.electronAPI.deleteTrashEntry).toHaveBeenCalledWith(
        "11111111-1111-4111-8111-111111111111",
      ),
    );
  });

  it("asks before Empty Trash and reports what it deleted", async () => {
    render(<TrashPage />);
    await screen.findByText("Old walkthrough");
    fireEvent.click(screen.getByRole("button", { name: "Empty Trash" }));
    expect(window.electronAPI.emptyTrash).not.toHaveBeenCalled();
    const dialog = screen.getByRole("alertdialog");
    expect(within(dialog).getByRole("heading", { name: "Empty the Trash?" })).toBeInTheDocument();
    expect(within(dialog).getByText(/All 2 items in Trash/)).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Empty Trash" }));
    });
    await waitFor(() => expect(window.electronAPI.emptyTrash).toHaveBeenCalledOnce());
    expect(getToasts().map((toast) => toast.message)).toContain("Deleted 2 items from the Trash.");
  });
});
