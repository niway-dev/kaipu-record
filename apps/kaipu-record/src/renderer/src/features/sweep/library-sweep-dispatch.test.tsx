import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryVideo } from "@renderer/features/library/types";
import type { CloudTransfersState } from "@renderer/features/transfers/use-cloud-transfers";
import { LibrarySweep } from "./library-sweep";

const fake = vi.hoisted(() => {
  const day = 24 * 60 * 60 * 1000;
  const item = (assetId: string, localId: string, title: string, age: number) => ({
    assetId,
    localId,
    kind: "recording" as const,
    title,
    createdAt: Date.now() - age * day,
    sizeBytes: 1000,
    availability: "local" as const,
    favorite: false,
    sweepKeptUntil: null,
    readOnly: false,
    editorOpenedAt: null,
    derivedFromAssetId: null,
    evicted: false,
    transfer: { state: "idle" as const },
    inCloud: false,
  });
  const first = item("asset-a", "a", "Alpha", 70);
  const second = item("asset-b", "b", "Beta", 60);
  const state = {
    items: [first, second],
    history: [],
    laterOnce: [],
    total: 2,
  };
  const reset = () => {
    state.items = [first, second];
    state.history = [];
    state.laterOnce = [];
    state.total = 2;
  };
  const calls: Array<[string, string | undefined]> = [];
  const api = {
    state,
    sessionId: "session-1",
    open: vi.fn(async () => ({ ok: true as const, finalized: 0 })),
    dispatch: vi.fn((action: string, expectedAssetId?: string) => {
      calls.push([action, expectedAssetId]);
      return {
        item: state.items[0],
        action,
        direction: "left",
        index: 0,
      };
    }),
    reconcile: vi.fn(),
    applyAndClose: vi.fn(async () => null),
    undoBatch: vi.fn(async () => ({
      ok: true as const,
      batchId: "00000000-0000-4000-8000-000000000001",
      restored: [],
      failed: [],
    })),
    finalizeBatch: vi.fn(async () => ({ ok: true as const, purged: [] })),
    discard: vi.fn(),
  };
  return { calls, state, api, reset };
});

vi.mock("./use-sweep-session", () => ({
  useSweepSession: () => fake.api,
}));

function video(assetId: string, localId: string, title: string, ageDays: number): LibraryVideo {
  return {
    id: localId,
    assetId,
    kind: "recording",
    title,
    createdAt: Date.now() - ageDays * 24 * 60 * 60 * 1000,
    durationSeconds: 12,
    fileSizeBytes: 1000,
    cloudSizeBytes: null,
    thumbnailUrl: `thumb-${localId}.jpg`,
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
  };
}

const CLOUD: CloudTransfersState = {
  flagOn: false,
  transfers: [],
  transfersReady: true,
  auth: { kind: "signed-out" },
  authResolved: true,
  capacity: { kind: "loading" },
  usage: null,
  readiness: "flag-off",
  downloadReady: false,
  uploadMode: "local-only",
  refreshing: false,
  refreshQuota: vi.fn(async () => {}),
};

const wait = (ms: number): Promise<void> =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });

async function openDeck(): Promise<void> {
  render(
    <MemoryRouter initialEntries={["/library"]}>
      <LibrarySweep
        videos={[video("asset-a", "a", "Alpha", 70), video("asset-b", "b", "Beta", 60)]}
        cloud={CLOUD}
        refresh={vi.fn(async () => {})}
      />
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole("button", { name: /^Sweep, / }));
  fireEvent.click(screen.getByRole("button", { name: "Start sweeping" }));
  await waitFor(() => expect(screen.getByRole("heading", { name: "Alpha" })).toBeInTheDocument());
}

beforeEach(() => {
  localStorage.clear();
  fake.reset();
  fake.calls.length = 0;
  fake.api.dispatch.mockClear();
  fake.api.open.mockClear();
  fake.api.discard.mockClear();
});

afterEach(() => {
  localStorage.clear();
});

describe("LibrarySweep decision binding", () => {
  it("passes the rendered card's assetId from buttons, keyboard and Inspect", async () => {
    await openDeck();

    fake.calls.length = 0;
    fireEvent.click(screen.getByRole("button", { name: "Trash" }));
    await wait(500);
    expect(fake.calls).toEqual([["trash", "asset-a"]]);

    fake.calls.length = 0;
    fireEvent.click(screen.getByRole("button", { name: "Favourite" }));
    await wait(500);
    expect(fake.calls).toEqual([["favoriteOnly", "asset-a"]]);

    fake.calls.length = 0;
    fireEvent.keyDown(window, { key: "ArrowRight" });
    await wait(500);
    expect(fake.calls).toEqual([["keep", "asset-a"]]);

    fake.calls.length = 0;
    fireEvent.click(screen.getByRole("button", { name: "Delete now" }));
    await wait(500);
    expect(fake.calls).toEqual([["deleteNow", "asset-a"]]);

    fake.calls.length = 0;
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    await wait(500);
    expect(fake.calls).toEqual([["trash", "asset-a"]]);

    fireEvent.keyDown(window, { key: " " });
    const inspect = await waitFor(() => {
      const area = document.querySelector<HTMLElement>('[data-ui-area="library.sweepInspect"]');
      if (!area) throw new Error("inspect not open");
      return area;
    });
    fake.calls.length = 0;
    fireEvent.click(within(inspect).getByRole("button", { name: "Keep" }));
    await wait(500);
    expect(fake.calls).toEqual([["keep", "asset-a"]]);

    fake.calls.length = 0;
    fireEvent.click(screen.getByRole("button", { name: "Favourite" }));
    await wait(500);
    expect(fake.calls).toEqual([["favoriteOnly", "asset-a"]]);
  });

  it("sends the renderer's card on a drag-up decision", async () => {
    await openDeck();
    const card = document.querySelector<HTMLElement>('[data-sweep-card="true"]')!;
    fireEvent.pointerDown(card, { button: 0, clientX: 200, clientY: 200 });
    await wait(50);
    const move = new Event("pointermove");
    Object.defineProperty(move, "clientX", { value: 200 });
    Object.defineProperty(move, "clientY", { value: 0 });
    window.dispatchEvent(move);
    window.dispatchEvent(new Event("pointerup"));
    await wait(500);
    expect(fake.calls).toEqual([["favoriteOnly", "asset-a"]]);
  });

  it("ignores decisions when the rendered card differs from the session top card", async () => {
    const hash = vi.spyOn(window.electronAPI, "hashSweepCandidates").mockResolvedValue({
      ok: true,
      hashes: [
        { assetId: "asset-a", sha256: "same" },
        { assetId: "asset-b", sha256: "same" },
      ],
      cancelled: false,
    });
    try {
      await openDeck();
      expect(await screen.findByText(/Possible duplicate/)).toBeInTheDocument();
      fake.state.items = [fake.state.items[1]!, fake.state.items[0]!];
      fake.calls.length = 0;
      fireEvent.keyDown(window, { key: "ArrowRight" });
      await wait(500);
      expect(fake.calls).toEqual([]);
      fireEvent.click(screen.getByRole("button", { name: "Trash" }));
      await wait(500);
      expect(fake.calls).toEqual([]);
    } finally {
      hash.mockRestore();
    }
  });
});
