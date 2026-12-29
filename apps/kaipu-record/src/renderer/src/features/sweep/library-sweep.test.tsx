import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryVideo } from "@renderer/features/library/types";
import type { CloudTransfersState } from "@renderer/features/transfers/use-cloud-transfers";
import type { AuthStatus } from "@shared/types/auth";
import type { CapacityView } from "@kaipu/domain/capacity";
import type { StorageUsage } from "@shared/types/cloud-storage";
import type { SweepApplyDecision } from "@shared/types/library-sweep";
import { ToastHost } from "@renderer/ui/toast";
import { dismissToast, getToasts } from "@renderer/ui/toast-store";
import { LibrarySweep } from "./library-sweep";

const captureEventMock = vi.hoisted(() => vi.fn());
vi.mock("@renderer/features/analytics", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@renderer/features/analytics")>();
  return { ...actual, captureEvent: captureEventMock };
});
vi.mock("@renderer/features/workspaces/workspaces-context", () => ({
  useOptionalWorkspaces: () => ({
    active: { id: "w1", name: "Demo workspace", sync: null, connection: null },
  }),
}));

const DAY = 24 * 60 * 60 * 1000;
const MB = 1_000_000;
const BATCH = "00000000-0000-4000-8000-000000000001";
const realApi = window.electronAPI;

const USAGE: StorageUsage = {
  capacityBytes: 250 * MB,
  usedBytes: 100 * MB,
  reservedBytes: 0,
  availableBytes: 150 * MB,
  pendingUploads: 0,
  uploadsEnabled: true,
  cloudUploads: true,
};
const USAGE_VIEW: CapacityView = {
  kind: "usage",
  usage: USAGE,
  staleSince: null,
  suspended: false,
};

function video(overrides: Partial<LibraryVideo> = {}): LibraryVideo {
  return {
    id: "local",
    assetId: "asset",
    kind: "recording",
    title: "Clip",
    createdAt: Date.now() - 60 * DAY,
    durationSeconds: 12,
    fileSizeBytes: 10 * MB,
    cloudSizeBytes: null,
    thumbnailUrl: null,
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
    capture: { mode: "screen", width: 1920, height: 1080, ratio: null },
    ...overrides,
  };
}

function oldVideos(): LibraryVideo[] {
  return [
    video({
      id: "old-pricing",
      assetId: "asset-pricing",
      kind: "screenshot",
      title: "Old pricing table",
      createdAt: Date.now() - 400 * DAY,
      durationSeconds: 0,
      fileSizeBytes: 2 * MB,
      capture: null,
    }),
    video({
      id: "old-checkin",
      assetId: "asset-checkin",
      title: "Quarterly check-in",
      createdAt: Date.now() - 120 * DAY,
      fileSizeBytes: 20 * MB,
    }),
    video({
      id: "old-flight",
      assetId: "asset-flight",
      kind: "screenshot",
      title: "Flight confirmation",
      createdAt: Date.now() - 45 * DAY,
      durationSeconds: 0,
      fileSizeBytes: 1 * MB,
      capture: null,
    }),
  ];
}

function cloudState(overrides: Partial<CloudTransfersState> = {}): CloudTransfersState {
  const auth: AuthStatus = { kind: "signed-out" };
  return {
    flagOn: false,
    transfers: [],
    transfersReady: true,
    auth,
    authResolved: true,
    capacity: { kind: "loading" },
    usage: null,
    readiness: "flag-off",
    downloadReady: false,
    uploadMode: "local-only",
    refreshing: false,
    refreshQuota: vi.fn(async () => {}),
    ...overrides,
  };
}

function readyCloud(overrides: Partial<CloudTransfersState> = {}): CloudTransfersState {
  return cloudState({
    flagOn: true,
    readiness: "ready",
    capacity: USAGE_VIEW,
    usage: USAGE,
    uploadMode: "manual",
    auth: {
      kind: "signed-in",
      userId: "u1",
      email: "a@b.c",
      name: "Ana",
      entitlements: { features: { cloudUploads: true } },
    } as AuthStatus,
    ...overrides,
  });
}

const beginSweep = vi.fn(async () => ({ ok: true as const, finalized: 0 }));
const applySweep = vi.fn(async (decisions: readonly SweepApplyDecision[]) => ({
  batchId: BATCH,
  applied: decisions.map((decision) => ({ ...decision })),
  failed: [] as Array<{ assetId: string; action: SweepApplyDecision["action"]; reason: string }>,
}));
const undoSweep = vi.fn(async () => ({
  ok: true as const,
  batchId: BATCH,
  restored: [] as Array<{ assetId: string; action: SweepApplyDecision["action"] }>,
  failed: [] as Array<{
    assetId: string;
    action: SweepApplyDecision["action"];
    reason: string;
  }>,
}));
const finalizeSweep = vi.fn(async () => ({ ok: true as const, purged: [] }));
const hashSweepCandidates = vi.fn(async () => ({
  ok: true as const,
  hashes: [],
  cancelled: false,
}));
const cancelSweepHashes = vi.fn(async () => {});
const beginBrowserSignIn = vi.fn(async () => ({ ok: true as const }));
const cancelBrowserSignIn = vi.fn(async () => {});
const resendVerificationEmail = vi.fn(async () => ({ ok: true as const, sentAt: Date.now() }));
const setOverride = vi.fn(async () => ({
  ok: true as const,
  settings: await realApi.getSettings(),
}));

function installApi(): void {
  window.electronAPI = {
    ...realApi,
    beginSweep,
    applySweep,
    undoSweep,
    finalizeSweep,
    hashSweepCandidates,
    cancelSweepHashes,
    beginBrowserSignIn,
    cancelBrowserSignIn,
    resendVerificationEmail,
    getAuthStatus: async () => ({ kind: "signed-out" }),
    settingsScope: { ...realApi.settingsScope, setOverride },
  } as typeof window.electronAPI;
}

function renderSweep(
  videos: LibraryVideo[],
  cloud: CloudTransfersState = cloudState(),
): { refresh: ReturnType<typeof vi.fn> } {
  const refresh = vi.fn(async () => {});
  render(
    <MemoryRouter initialEntries={["/library"]}>
      <LibrarySweep videos={videos} cloud={cloud} refresh={refresh} />
      <ToastHost />
    </MemoryRouter>,
  );
  return { refresh };
}

const wait = (ms: number): Promise<void> =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });

async function openDeck(videos = oldVideos()): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: /^Sweep, / }));
  fireEvent.click(screen.getByRole("button", { name: "Start sweeping" }));
  await waitFor(() =>
    expect(screen.getByRole("heading", { name: videos[0]!.title })).toBeInTheDocument(),
  );
}

async function decide(key: string): Promise<void> {
  fireEvent.keyDown(window, { key });
  await wait(350);
}

beforeEach(() => {
  localStorage.clear();
  installApi();
  beginSweep.mockClear();
  applySweep.mockClear();
  undoSweep.mockClear();
  finalizeSweep.mockClear();
  hashSweepCandidates.mockClear();
  cancelSweepHashes.mockClear();
  beginBrowserSignIn.mockClear();
  setOverride.mockClear();
  captureEventMock.mockClear();
});

afterEach(() => {
  window.electronAPI = realApi;
  for (const toast of getToasts()) dismissToast(toast.id);
  localStorage.clear();
});

describe("LibrarySweep entry and nudge", () => {
  it("shows the queue count and a nudge at most once in 30 days", async () => {
    renderSweep(oldVideos());
    expect(screen.getByRole("button", { name: "Sweep, 3 old captures" })).toBeInTheDocument();
    expect(await screen.findByText("3 captures are over 30 days old")).toBeInTheDocument();
    expect(localStorage.getItem("kaipu.sweep.nudgeShownAt")).not.toBeNull();
  });

  it("does not bring the nudge back within 30 days", async () => {
    localStorage.setItem("kaipu.sweep.nudgeShownAt", String(Date.now() - 10 * DAY));
    const first = render(
      <MemoryRouter initialEntries={["/library"]}>
        <LibrarySweep videos={oldVideos()} cloud={cloudState()} refresh={vi.fn(async () => {})} />
      </MemoryRouter>,
    );
    await wait(30);
    expect(screen.queryByText(/captures are over 30 days old/)).toBeNull();
    first.unmount();

    localStorage.setItem("kaipu.sweep.nudgeShownAt", String(Date.now() - 31 * DAY));
    renderSweep(oldVideos());
    expect(await screen.findByText("3 captures are over 30 days old")).toBeInTheDocument();
  });

  it("shows a check and no nudge when nothing is old", async () => {
    renderSweep([
      video({ id: "fresh", assetId: "fresh", title: "Fresh", createdAt: Date.now() - 2 * DAY }),
    ]);
    expect(
      screen.getByRole("button", { name: "Sweep, nothing old to review" }),
    ).toBeInTheDocument();
    await wait(30);
    expect(screen.queryByText(/are over 30 days old/)).toBeNull();
  });

  it("shows intro counts and opens the deck on Start", async () => {
    renderSweep(oldVideos());
    fireEvent.click(screen.getByRole("button", { name: "Sweep, 3 old captures" }));
    expect(screen.getByRole("heading", { name: "3 captures to look at" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "30+ days, 3 items" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "90+ days, 2 items" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Everything, 3 items" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Start sweeping" }));
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Old pricing table" })).toBeInTheDocument(),
    );
    expect(beginSweep).toHaveBeenCalledOnce();
    expect(captureEventMock).toHaveBeenCalledWith("sweep_opened", {
      ageFilter: "30",
      queueSize: 3,
    });
  });
});

describe("LibrarySweep deck keys and data safety", () => {
  it("ignores repeated keys, focused inputs and keys under an open sheet", async () => {
    renderSweep(oldVideos(), cloudState({ readiness: "signed-out", flagOn: true }));
    await openDeck();

    fireEvent.keyDown(window, { key: "ArrowLeft", repeat: true });
    await wait(350);
    expect(screen.getByRole("heading", { name: "Old pricing table" })).toBeInTheDocument();

    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();
    fireEvent.keyDown(input, { key: "ArrowLeft" });
    await wait(350);
    expect(screen.getByRole("heading", { name: "Old pricing table" })).toBeInTheDocument();
    input.remove();

    fireEvent.keyDown(window, { key: "ArrowUp" });
    expect(
      await screen.findByRole("heading", { name: "Sign in to use Kaipu Cloud" }),
    ).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    await wait(350);
    expect(screen.getByRole("heading", { name: "Old pricing table" })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: "Sign in to use Kaipu Cloud" })).toBeNull(),
    );
    fireEvent.keyDown(window, { key: "Escape" });
    await wait(30);
    expect(applySweep).not.toHaveBeenCalled();
  });

  it("decides with the buttons and keyboard, and undo brings the card back", async () => {
    renderSweep(oldVideos());
    await openDeck();

    fireEvent.click(screen.getByRole("button", { name: "Trash" }));
    await wait(350);
    expect(screen.getByRole("heading", { name: "Quarterly check-in" })).toBeInTheDocument();
    expect(screen.getByText("1 / 3")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "z" });
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Old pricing table" })).toBeInTheDocument(),
    );

    await decide("ArrowLeft");
    expect(screen.getByRole("heading", { name: "Quarterly check-in" })).toBeInTheDocument();
    await decide("ArrowRight");
    expect(screen.getByRole("heading", { name: "Flight confirmation" })).toBeInTheDocument();
    await decide("ArrowDown");
    expect(screen.getByRole("heading", { name: "Flight confirmation" })).toBeInTheDocument();
    await decide("Backspace");
    expect(screen.getByText("All swept!")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(applySweep).toHaveBeenCalledOnce());
    expect(applySweep).toHaveBeenCalledWith([
      { assetId: "asset-pricing", action: "trash" },
      { assetId: "asset-checkin", action: "keep" },
      { assetId: "asset-flight", action: "deleteNow" },
    ]);
  });

  it("cloud ↑ uploads when ready and fits", async () => {
    const only = [oldVideos()[0]!];
    renderSweep(only, readyCloud());
    await openDeck(only);
    await decide("ArrowUp");
    expect(screen.getByText("All swept!")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(applySweep).toHaveBeenCalledOnce());
    expect(applySweep).toHaveBeenCalledWith([{ assetId: "asset-pricing", action: "cloud" }]);
  });

  it("stamp and button read Favourite when Cloud is off", async () => {
    const only = [oldVideos()[0]!];
    renderSweep(only, cloudState({ readiness: "flag-off" }));
    await openDeck(only);
    expect(screen.getByRole("button", { name: "Favourite" })).toBeInTheDocument();
    expect(screen.getAllByText("FAVOURITE").length).toBeGreaterThan(0);
    await decide("ArrowUp");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(applySweep).toHaveBeenCalledOnce());
    expect(applySweep).toHaveBeenCalledWith([{ assetId: "asset-pricing", action: "favoriteOnly" }]);
  });

  it("says once in a session that trashing a cloud item takes its cloud copy", async () => {
    const cloudVideos = [
      video({ id: "c1", assetId: "cloud-1", title: "Cloud one", availability: "local-and-cloud" }),
      video({ id: "c2", assetId: "cloud-2", title: "Cloud two", availability: "local-and-cloud" }),
    ];
    renderSweep(cloudVideos);
    await openDeck(cloudVideos);
    await decide("ArrowLeft");
    expect(document.querySelector('[data-ui-area="library.sweepTrashNotice"]')).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Got it" }));
    fireEvent.keyDown(window, { key: "z" });
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Cloud one" })).toBeInTheDocument(),
    );
    await decide("ArrowLeft");
    expect(document.querySelector('[data-ui-area="library.sweepTrashNotice"]')).toBeNull();
  });
});

describe("LibrarySweep cloud sheet", () => {
  it("local-only turns Cloud on with Manual and decides cloud", async () => {
    const only = [oldVideos()[0]!];
    renderSweep(only, cloudState({ readiness: "local-only", flagOn: true }));
    await openDeck(only);
    fireEvent.click(screen.getByRole("button", { name: "Cloud" }));
    expect(
      await screen.findByRole("heading", { name: "Favourites live in Kaipu Cloud" }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Turn on Cloud and upload" }));
    await waitFor(() => expect(setOverride).toHaveBeenCalledWith("w1", "uploadMode", "manual"));
    await wait(350);
    expect(screen.getByText("All swept!")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(applySweep).toHaveBeenCalledOnce());
    expect(applySweep).toHaveBeenCalledWith([{ assetId: "asset-pricing", action: "cloud" }]);
  });

  it("signed-out signs in without losing the sweep, then can favourite", async () => {
    const only = [oldVideos()[0]!];
    renderSweep(only, cloudState({ readiness: "signed-out", flagOn: true }));
    await openDeck(only);
    await decide("ArrowUp");
    expect(
      await screen.findByRole("heading", { name: "Sign in to use Kaipu Cloud" }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sign in and upload" }));
    await waitFor(() => expect(beginBrowserSignIn).toHaveBeenCalledWith("sign-in"));
    expect(
      await screen.findByText("Finish signing in in your browser. This sweep stays open."),
    ).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Old pricing table" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Just mark as favourite" }));
    await wait(350);
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(applySweep).toHaveBeenCalledOnce());
    expect(applySweep).toHaveBeenCalledWith([{ assetId: "asset-pricing", action: "favoriteOnly" }]);
  });

  it("over-quota says how much is missing and offers the favourite", async () => {
    const usage: StorageUsage = {
      ...USAGE,
      capacityBytes: 100 * MB,
      usedBytes: 80 * MB,
      reservedBytes: 0,
      availableBytes: 20 * MB,
    };
    const big = [
      video({
        id: "big",
        assetId: "asset-big",
        title: "Big recording",
        fileSizeBytes: 30 * MB,
      }),
    ];
    renderSweep(
      big,
      readyCloud({
        usage,
        capacity: { kind: "usage", usage, staleSince: null, suspended: false },
      }),
    );
    await openDeck(big);
    await decide("ArrowUp");
    expect(
      await screen.findByRole("heading", { name: "Not enough space in Cloud" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/10 MB more space/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Just mark as favourite" }));
    await wait(350);
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(applySweep).toHaveBeenCalledOnce());
    expect(applySweep).toHaveBeenCalledWith([{ assetId: "asset-big", action: "favoriteOnly" }]);
  });

  it("too-big names the file limit and offers the favourite", async () => {
    const huge = [
      video({
        id: "huge",
        assetId: "asset-huge",
        title: "Huge recording",
        fileSizeBytes: 2_000_000_000,
      }),
    ];
    renderSweep(huge, readyCloud());
    await openDeck(huge);
    await decide("ArrowUp");
    expect(
      await screen.findByRole("heading", { name: "Too big for Kaipu Cloud" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/1\.0 GB limit for recordings/)).toBeInTheDocument();
  });
});

describe("LibrarySweep summary, apply and undo", () => {
  it("applies, shows the toast with two actions, finalizes on close and refreshes", async () => {
    const { refresh } = renderSweep(oldVideos());
    await openDeck();
    await decide("ArrowLeft");
    await decide("ArrowRight");
    await decide("ArrowRight");
    expect(screen.getByText("All swept!")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));

    expect(await screen.findByText("Sweep finished")).toBeInTheDocument();
    expect(
      screen.getByText("1 in Trash for 30 days · 0 deleted · 2 kept · 0 uploading"),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Undo all" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open Trash" })).toBeInTheDocument();
    expect(refresh).toHaveBeenCalled();
    expect(applySweep).toHaveBeenCalledWith([
      { assetId: "asset-pricing", action: "trash" },
      { assetId: "asset-checkin", action: "keep" },
      { assetId: "asset-flight", action: "keep" },
    ]);
    expect(captureEventMock).toHaveBeenCalledWith("sweep_finished", {
      trash: 1,
      deleteNow: 0,
      keep: 2,
      cloud: 0,
      favoriteOnly: 0,
      failed: 0,
    });
    expect(JSON.stringify(captureEventMock.mock.calls)).not.toContain("Old pricing table");

    const toast = screen.getByRole("alert");
    fireEvent.click(within(toast).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(finalizeSweep).toHaveBeenCalledWith(BATCH));
  });

  it("Undo all restores and the undo toast closing does not finalize early", async () => {
    undoSweep.mockResolvedValueOnce({
      ok: true as const,
      batchId: BATCH,
      restored: [
        { assetId: "asset-pricing", action: "keep" },
        { assetId: "asset-checkin", action: "keep" },
        { assetId: "asset-flight", action: "keep" },
      ],
      failed: [],
    });
    const { refresh } = renderSweep(oldVideos());
    await openDeck();
    await decide("ArrowRight");
    await decide("ArrowRight");
    await decide("ArrowRight");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await screen.findByText("Sweep finished");
    fireEvent.click(screen.getByRole("button", { name: "Undo all" }));
    await waitFor(() => expect(undoSweep).toHaveBeenCalledWith(BATCH));
    expect(await screen.findByText("Sweep undone")).toBeInTheDocument();
    expect(screen.getByText("3 captures restored")).toBeInTheDocument();
    expect(finalizeSweep).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalled();
    expect(captureEventMock).toHaveBeenCalledWith("sweep_undone", { restored: 3, failed: 0 });
  });

  it("a partial undo names failures and keeps Undo all reachable for retry", async () => {
    undoSweep
      .mockResolvedValueOnce({
        ok: true as const,
        batchId: BATCH,
        restored: [{ assetId: "asset-pricing", action: "cloud" }],
        failed: [{ assetId: "asset-checkin", action: "cloud", reason: "cloud-origin-unproven" }],
      })
      .mockResolvedValueOnce({
        ok: true as const,
        batchId: BATCH,
        restored: [{ assetId: "asset-checkin", action: "cloud" }],
        failed: [],
      });
    renderSweep(oldVideos(), readyCloud());
    await openDeck();
    await decide("ArrowUp");
    await decide("ArrowUp");
    await decide("ArrowUp");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await screen.findByText("Sweep finished");
    fireEvent.click(screen.getByRole("button", { name: "Undo all" }));
    expect(await screen.findByText("Sweep was only partly undone")).toBeInTheDocument();
    expect(screen.getByText(/Its cloud copy may predate this sweep/)).toBeInTheDocument();
    expect(screen.getByText(/1 capture restored/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Undo all" }));
    await waitFor(() => expect(undoSweep).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("Sweep undone")).toBeInTheDocument();
    expect(finalizeSweep).not.toHaveBeenCalled();
  });

  it("names skipped items with their reason and keeps Undo all for applied ones", async () => {
    applySweep.mockResolvedValueOnce({
      batchId: BATCH,
      applied: [{ assetId: "asset-pricing", action: "keep" }],
      failed: [
        { assetId: "asset-checkin", action: "trash", reason: "open-in-editor" },
        { assetId: "asset-flight", action: "trash", reason: "invalid-decision" },
      ],
    });
    renderSweep(oldVideos());
    await openDeck();
    await decide("ArrowRight");
    await decide("ArrowLeft");
    await decide("ArrowLeft");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(await screen.findByText("Sweep finished")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Undo all" })).toBeInTheDocument();
    expect(await screen.findByText("2 captures stayed in the Library")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Quarterly check-in: It's open in an editor. Close it there, then try again. · Flight confirmation: It was decided more than once.",
      ),
    ).toBeInTheDocument();
  });

  it("no toast and no apply when nothing was decided", async () => {
    renderSweep(oldVideos());
    await openDeck();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(applySweep).not.toHaveBeenCalled());
    expect(screen.queryByText("Sweep finished")).toBeNull();
    expect(getToasts()).toHaveLength(0);
  });

  it("Free it now confirms and applies the Trash entries as Delete now", async () => {
    renderSweep(oldVideos());
    await openDeck();
    await decide("ArrowLeft");
    await decide("ArrowRight");
    await decide("ArrowRight");
    expect(screen.getByText("All swept!")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Free it now" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("Delete these items now?")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(applySweep).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Free it now" }));
    const dialog2 = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog2).getByRole("button", { name: "Delete now" }));
    await waitFor(() => expect(applySweep).toHaveBeenCalledOnce());
    expect(applySweep).toHaveBeenCalledWith([
      { assetId: "asset-pricing", action: "deleteNow" },
      { assetId: "asset-checkin", action: "keep" },
      { assetId: "asset-flight", action: "keep" },
    ]);
    expect(
      await screen.findByText("0 in Trash for 30 days · 1 deleted · 2 kept · 0 uploading"),
    ).toBeInTheDocument();
  });
});
