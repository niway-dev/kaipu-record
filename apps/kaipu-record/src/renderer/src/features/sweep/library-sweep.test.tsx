import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryVideo } from "@renderer/features/library/types";
import type { CloudTransfersState } from "@renderer/features/transfers/use-cloud-transfers";
import type { AuthStatus } from "@shared/types/auth";
import type { CapacityView } from "@kaipu/domain/capacity";
import type { StorageUsage } from "@shared/types/cloud-storage";
import type { SweepApplyDecision, SweepBeginResult } from "@shared/types/library-sweep";
import { switchFlushers } from "@renderer/features/workspaces/prepare-switch";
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

const beginSweep = vi.fn(async (): Promise<SweepBeginResult> => ({ ok: true, finalized: 0 }));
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
const hashSweepCandidates = vi.fn(
  async (
    _request?: unknown,
  ): Promise<{
    ok: true;
    hashes: Array<{ assetId: string; sha256: string }>;
    cancelled: boolean;
  }> => ({
    ok: true as const,
    hashes: [],
    cancelled: false,
  }),
);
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
    flagOverrides: { "library-sweep": true },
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
): {
  refresh: ReturnType<typeof vi.fn>;
  rerender: (nextVideos: LibraryVideo[], nextCloud?: CloudTransfersState) => void;
} {
  const refresh = vi.fn(async () => {});
  const build = (nextVideos: LibraryVideo[], nextCloud: CloudTransfersState) => (
    <MemoryRouter initialEntries={["/library"]}>
      <LibrarySweep videos={nextVideos} cloud={nextCloud} refresh={refresh} />
      <ToastHost />
    </MemoryRouter>
  );
  const result = render(build(videos, cloud));
  return {
    refresh,
    rerender: (nextVideos, nextCloud = cloud) => result.rerender(build(nextVideos, nextCloud)),
  };
}

function renderHarness(
  videos: LibraryVideo[],
  cloud: CloudTransfersState = cloudState(),
): {
  refresh: ReturnType<typeof vi.fn>;
  setShown: (shown: boolean) => void;
} {
  const refresh = vi.fn(async () => {});
  const build = (shown: boolean) => (
    <MemoryRouter initialEntries={["/library"]}>
      {shown && <LibrarySweep videos={videos} cloud={cloud} refresh={refresh} />}
      <ToastHost />
    </MemoryRouter>
  );
  const result = render(build(true));
  return { refresh, setShown: (shown) => result.rerender(build(shown)) };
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
  // The heading is in the DOM before React attaches the deck's key listener.
  await act(async () => {});
}

async function decide(key: string): Promise<void> {
  fireEvent.keyDown(window, { key });
  await wait(500);
}

beforeEach(() => {
  localStorage.clear();
  installApi();
  beginSweep.mockClear();
  applySweep.mockReset();
  applySweep.mockImplementation(async (decisions: readonly SweepApplyDecision[]) => ({
    batchId: BATCH,
    applied: decisions.map((decision) => ({ ...decision })),
    failed: [],
  }));
  undoSweep.mockReset();
  undoSweep.mockImplementation(async () => ({
    ok: true as const,
    batchId: BATCH,
    restored: [],
    failed: [],
  }));
  finalizeSweep.mockClear();
  hashSweepCandidates.mockReset();
  hashSweepCandidates.mockImplementation(async () => ({
    ok: true as const,
    hashes: [],
    cancelled: false,
  }));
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
    await wait(500);
    expect(screen.getByRole("heading", { name: "Old pricing table" })).toBeInTheDocument();

    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();
    fireEvent.keyDown(input, { key: "ArrowLeft" });
    await wait(500);
    expect(screen.getByRole("heading", { name: "Old pricing table" })).toBeInTheDocument();
    input.remove();

    fireEvent.keyDown(window, { key: "ArrowUp" });
    expect(
      await screen.findByRole("heading", { name: "Sign in to use Kaipu Cloud" }),
    ).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    await wait(500);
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
    expect(screen.getByRole("button", { name: "Older than 30 days" })).toBeDisabled();
    await wait(500);
    expect(screen.getByRole("button", { name: "Older than 30 days" })).toBeEnabled();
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
    renderSweep(
      only,
      cloudState({ readiness: "local-only", flagOn: true, usage: USAGE, capacity: USAGE_VIEW }),
    );
    await openDeck(only);
    fireEvent.click(screen.getByRole("button", { name: "Cloud" }));
    expect(
      await screen.findByRole("heading", { name: "Favourites live in Kaipu Cloud" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/captures you swipe up in this sweep upload when it closes/),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Turn on Cloud and upload" }));
    await waitFor(() => expect(setOverride).toHaveBeenCalledWith("w1", "uploadMode", "manual"));
    await wait(500);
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
    await wait(500);
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(applySweep).toHaveBeenCalledOnce());
    expect(applySweep).toHaveBeenCalledWith([{ assetId: "asset-pricing", action: "favoriteOnly" }]);
  });

  it("with no cap, says how much is used instead of how much is left", async () => {
    const usage: StorageUsage = { ...USAGE, capacityBytes: null, availableBytes: null };
    renderSweep(
      oldVideos(),
      readyCloud({
        usage,
        capacity: { kind: "usage", usage, staleSince: null, suspended: false },
      }),
    );
    await openDeck();
    expect(screen.getByText("100 MB used in Cloud")).toBeInTheDocument();
    expect(screen.queryByText(/left in Cloud|left after/)).not.toBeInTheDocument();
    await decide("ArrowUp");
    expect(screen.getByText("102 MB used after these uploads")).toBeInTheDocument();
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
    await wait(500);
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
        failed: [{ assetId: "asset-checkin", action: "cloud", reason: "cloud-delete-failed" }],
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
    expect(screen.getByText(/Its new cloud copy couldn't be deleted/)).toBeInTheDocument();
    expect(screen.getByText(/1 capture restored/)).toBeInTheDocument();
    const retryToast = getToasts().find((toast) => toast.message.includes("partly"));
    expect(retryToast?.sticky).toBe(true);
    expect(retryToast?.onDismiss).toBeUndefined();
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
    expect(captureEventMock).toHaveBeenCalledWith("sweep_finished", {
      trash: 0,
      deleteNow: 1,
      keep: 2,
      cloud: 0,
      favoriteOnly: 0,
      failed: 0,
    });
  });
});

describe("LibrarySweep review fixes", () => {
  it("ignores a second decision before the fly-out commits", async () => {
    renderSweep(oldVideos());
    await openDeck();
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft" }));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    });
    await wait(500);
    expect(screen.getByRole("heading", { name: "Quarterly check-in" })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(applySweep).toHaveBeenCalledOnce());
    expect(applySweep).toHaveBeenCalledWith([{ assetId: "asset-pricing", action: "trash" }]);
  });

  it("ignores a decision when reconcile changed the top card under it", async () => {
    const [first, second] = oldVideos();
    const { rerender } = renderSweep([first!, second!]);
    await openDeck([first!, second!]);
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    rerender([second!]);
    await wait(60);
    expect(screen.getByRole("heading", { name: second!.title })).toBeInTheDocument();
    await wait(400);
    expect(screen.getByRole("heading", { name: second!.title })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    await wait(50);
    expect(applySweep).not.toHaveBeenCalled();
  });

  it("pointercancel only resets the drag, never inspects or trashes", async () => {
    renderSweep(oldVideos());
    await openDeck();
    const card = document.querySelector<HTMLElement>('[data-sweep-card="true"]')!;
    fireEvent.pointerDown(card, { button: 0 });
    fireEvent.pointerCancel(window);
    expect(document.querySelector('[data-ui-area="library.sweepInspect"]')).toBeNull();
    expect(screen.getByRole("heading", { name: "Old pricing table" })).toBeInTheDocument();
    await wait(500);
    expect(screen.getByRole("heading", { name: "Old pricing table" })).toBeInTheDocument();
  });

  it("Open Trash keeps the result toast and does not finalize; closing it does", async () => {
    const only = [oldVideos()[0]!];
    renderSweep(only);
    await openDeck(only);
    await decide("ArrowLeft");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await screen.findByText("Sweep finished");
    fireEvent.click(screen.getByRole("button", { name: "Open Trash" }));
    expect(finalizeSweep).not.toHaveBeenCalled();
    expect(screen.getByText("Sweep finished")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Undo all" })).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(finalizeSweep).toHaveBeenCalledWith(BATCH));
  });

  it("hides Open Trash when nothing went to Trash", async () => {
    const only = [oldVideos()[0]!];
    renderSweep(only);
    await openDeck(only);
    await decide("ArrowRight");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await screen.findByText("Sweep finished");
    expect(screen.queryByRole("button", { name: "Open Trash" })).toBeNull();
  });

  it("applies on unmount and shows the result toast with Undo all", async () => {
    const { setShown } = renderHarness(oldVideos());
    await openDeck();
    await decide("ArrowRight");
    setShown(false);
    await waitFor(() => expect(applySweep).toHaveBeenCalledOnce());
    expect(await screen.findByText("Sweep finished")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Undo all" })).toBeInTheDocument();
    expect(captureEventMock).toHaveBeenCalledWith("sweep_finished", {
      trash: 0,
      deleteNow: 0,
      keep: 1,
      cloud: 0,
      favoriteOnly: 0,
      failed: 0,
    });
    fireEvent.click(screen.getByRole("button", { name: "Undo all" }));
    await waitFor(() => expect(undoSweep).toHaveBeenCalledWith(BATCH));
  });

  it("discards instead of applying when the flag turned off before unmount", async () => {
    const { setShown } = renderHarness(oldVideos());
    await openDeck();
    await decide("ArrowRight");
    (window.electronAPI as unknown as { flagOverrides: Record<string, boolean> }).flagOverrides = {
      "library-sweep": false,
    };
    setShown(false);
    await wait(80);
    expect(applySweep).not.toHaveBeenCalled();
    expect(getToasts().some((toast) => toast.message === "Sweep finished")).toBe(false);
  });

  it("does not finalize a partial-undo toast and only offers Retry when retryable", async () => {
    undoSweep.mockResolvedValueOnce({
      ok: true as const,
      batchId: BATCH,
      restored: [{ assetId: "asset-pricing", action: "cloud" }],
      failed: [{ assetId: "asset-checkin", action: "cloud", reason: "cloud-origin-unproven" }],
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
    expect(screen.queryByRole("button", { name: "Undo all" })).toBeNull();
    const retryToast = getToasts().find((toast) => toast.message.includes("partly"));
    expect(retryToast?.sticky).toBe(false);
    expect(retryToast?.onDismiss).toBeUndefined();
    fireEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Close" }));
    await wait(30);
    expect(finalizeSweep).not.toHaveBeenCalled();
  });

  it("keeps GIFs favourite-only without opening the local-only sheet", async () => {
    const gif = [
      video({
        id: "gif",
        assetId: "asset-gif",
        kind: "gif",
        title: "Moving loop",
        gif: { width: 480, height: 270, fps: 10 },
        capture: null,
      }),
    ];
    renderSweep(
      gif,
      cloudState({ readiness: "local-only", flagOn: true, usage: USAGE, capacity: USAGE_VIEW }),
    );
    await openDeck(gif);
    fireEvent.click(screen.getByRole("button", { name: "Favourite" }));
    expect(screen.queryByRole("heading", { name: "Favourites live in Kaipu Cloud" })).toBeNull();
    expect(setOverride).not.toHaveBeenCalled();
    await wait(500);
    expect(screen.getByText("All swept!")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(applySweep).toHaveBeenCalledOnce());
    expect(applySweep).toHaveBeenCalledWith([{ assetId: "asset-gif", action: "favoriteOnly" }]);
  });

  it("opens the too-big sheet directly when local-only turns Cloud on", async () => {
    const huge = [
      video({
        id: "huge",
        assetId: "asset-huge",
        title: "Huge recording",
        fileSizeBytes: 2_000_000_000,
      }),
    ];
    renderSweep(
      huge,
      cloudState({ readiness: "local-only", flagOn: true, usage: USAGE, capacity: USAGE_VIEW }),
    );
    await openDeck(huge);
    fireEvent.click(screen.getByRole("button", { name: "Cloud" }));
    expect(
      await screen.findByRole("heading", { name: "Too big for Kaipu Cloud" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Favourites live in Kaipu Cloud" })).toBeNull();
    expect(setOverride).not.toHaveBeenCalled();
    expect(applySweep).not.toHaveBeenCalled();
  });

  it("hashes survive a decision made while the request is in flight", async () => {
    const first = video({
      id: "dup-a",
      assetId: "asset-dup-a",
      title: "Alpha copy",
      createdAt: Date.now() - 70 * DAY,
      fileSizeBytes: 5000,
    });
    const second = video({
      id: "dup-b",
      assetId: "asset-dup-b",
      title: "Beta copy",
      createdAt: Date.now() - 60 * DAY,
      fileSizeBytes: 5000,
    });
    let resolveHash!: (value: {
      ok: true;
      hashes: Array<{ assetId: string; sha256: string }>;
      cancelled: boolean;
    }) => void;
    hashSweepCandidates.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveHash = resolve;
        }),
    );
    renderSweep([first, second]);
    await openDeck([first, second]);
    await waitFor(() => expect(hashSweepCandidates).toHaveBeenCalledOnce());
    await decide("ArrowRight");
    expect(screen.getByRole("heading", { name: "Beta copy" })).toBeInTheDocument();
    resolveHash({
      ok: true,
      hashes: [
        { assetId: "asset-dup-a", sha256: "same" },
        { assetId: "asset-dup-b", sha256: "same" },
      ],
      cancelled: false,
    });
    expect(await screen.findByText(/Possible duplicate/)).toBeInTheDocument();
  });

  it("dismisses the previous Sweep toast when a new Sweep starts", async () => {
    const only = [oldVideos()[0]!];
    renderSweep(only);
    await openDeck(only);
    await decide("ArrowRight");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await screen.findByText("Sweep finished");
    fireEvent.click(screen.getByRole("button", { name: /^Sweep, / }));
    fireEvent.click(screen.getByRole("button", { name: "Start sweeping" }));
    await waitFor(() => expect(beginSweep).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText("Sweep finished")).toBeNull());
  });

  it("cycles to an empty filter range through the intro instead of an empty summary", async () => {
    const fortyFive = [
      video({
        id: "forty-five",
        assetId: "asset-45",
        title: "Forty five days",
        createdAt: Date.now() - 45 * DAY,
      }),
    ];
    renderSweep(fortyFive);
    await openDeck(fortyFive);
    fireEvent.click(screen.getByRole("button", { name: "Older than 30 days" }));
    expect(
      await screen.findByRole("heading", { name: "0 captures to look at" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("All swept!")).toBeNull();
    expect(screen.getByRole("button", { name: "No captures in this range" })).toBeDisabled();
  });

  it("ignores an up-drag when reconcile changed the card while dragging", async () => {
    const [first, second] = oldVideos();
    const { rerender } = renderSweep([first!, second!]);
    await openDeck([first!, second!]);
    const card = document.querySelector<HTMLElement>('[data-sweep-card="true"]')!;
    fireEvent.pointerDown(card, { button: 0, clientX: 200, clientY: 200 });
    await wait(30);
    rerender([second!]);
    await wait(60);
    expect(screen.getByRole("heading", { name: second!.title })).toBeInTheDocument();
    const move = new Event("pointermove");
    Object.defineProperty(move, "clientX", { value: 200 });
    Object.defineProperty(move, "clientY", { value: 0 });
    window.dispatchEvent(move);
    window.dispatchEvent(new Event("pointerup"));
    await wait(500);
    fireEvent.keyDown(window, { key: "Escape" });
    await wait(30);
    expect(applySweep).not.toHaveBeenCalled();
  });

  it("does not decide when the sheet closes while switching to Manual", async () => {
    let resolveSwitch!: (value: Awaited<ReturnType<typeof setOverride>>) => void;
    setOverride.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSwitch = resolve;
        }),
    );
    const only = [oldVideos()[0]!];
    renderSweep(
      only,
      cloudState({ readiness: "local-only", flagOn: true, usage: USAGE, capacity: USAGE_VIEW }),
    );
    await openDeck(only);
    fireEvent.click(screen.getByRole("button", { name: "Cloud" }));
    await screen.findByRole("heading", { name: "Favourites live in Kaipu Cloud" });
    fireEvent.click(screen.getByRole("button", { name: "Turn on Cloud and upload" }));
    await waitFor(() => expect(setOverride).toHaveBeenCalled());
    const sheet = document.querySelector<HTMLElement>('[data-ui-area="library.sweepCloudSheet"]')!;
    fireEvent.click(within(sheet).getAllByRole("button", { name: "Cancel" })[0]!);
    await waitFor(() =>
      expect(document.querySelector('[data-ui-area="library.sweepCloudSheet"]')).toBeNull(),
    );
    resolveSwitch({ ok: true, settings: await realApi.getSettings() });
    await wait(500);
    fireEvent.keyDown(window, { key: "Escape" });
    await wait(30);
    expect(applySweep).not.toHaveBeenCalled();
  });

  it("does not decide when the signed-out sheet closes during sign-in", async () => {
    const only = [oldVideos()[0]!];
    const { rerender } = renderSweep(only, cloudState({ readiness: "signed-out", flagOn: true }));
    await openDeck(only);
    await decide("ArrowUp");
    await screen.findByRole("heading", { name: "Sign in to use Kaipu Cloud" });
    fireEvent.click(screen.getByRole("button", { name: "Sign in and upload" }));
    await waitFor(() => expect(beginBrowserSignIn).toHaveBeenCalledWith("sign-in"));
    const sheet = document.querySelector<HTMLElement>('[data-ui-area="library.sweepCloudSheet"]')!;
    fireEvent.click(within(sheet).getAllByRole("button", { name: "Cancel" })[0]!);
    await waitFor(() =>
      expect(document.querySelector('[data-ui-area="library.sweepCloudSheet"]')).toBeNull(),
    );
    rerender(only, readyCloud());
    await wait(80);
    fireEvent.keyDown(window, { key: "Escape" });
    await wait(30);
    expect(applySweep).not.toHaveBeenCalled();
  });

  it("marks the open wait as busy and ignores a double Start", async () => {
    let resolveBegin!: (value: { ok: true; finalized: number }) => void;
    beginSweep.mockImplementationOnce(
      () =>
        new Promise<{ ok: true; finalized: number }>((resolve) => {
          resolveBegin = resolve;
        }),
    );
    const only = [oldVideos()[0]!];
    renderSweep(only);
    fireEvent.click(screen.getByRole("button", { name: /^Sweep, / }));
    fireEvent.click(screen.getByRole("button", { name: "Start sweeping" }));
    const busyStart = screen.getByRole("button", { name: "Start sweeping" });
    expect(busyStart).toBeDisabled();
    expect(busyStart).toHaveAttribute("aria-busy", "true");
    fireEvent.keyDown(window, { key: "Enter" });
    expect(beginSweep).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveBegin({ ok: true, finalized: 0 });
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Old pricing table" })).toBeInTheDocument(),
    );
  });

  it("closes and discards when Escape leaves while open is pending", async () => {
    let resolveBegin!: (value: { ok: true; finalized: number }) => void;
    beginSweep.mockImplementationOnce(
      () =>
        new Promise<{ ok: true; finalized: number }>((resolve) => {
          resolveBegin = resolve;
        }),
    );
    const only = [oldVideos()[0]!];
    renderSweep(only);
    fireEvent.click(screen.getByRole("button", { name: /^Sweep, / }));
    fireEvent.click(screen.getByRole("button", { name: "Start sweeping" }));
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Sweep" })).toBeNull());
    await act(async () => {
      resolveBegin({ ok: true, finalized: 0 });
      await Promise.resolve();
    });
    await wait(60);
    expect(screen.queryByRole("dialog", { name: "Sweep" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Old pricing table" })).toBeNull();
    expect(applySweep).not.toHaveBeenCalled();
  });

  it("closes and discards when the close button leaves while open is pending", async () => {
    let resolveBegin!: (value: { ok: true; finalized: number }) => void;
    beginSweep.mockImplementationOnce(
      () =>
        new Promise<{ ok: true; finalized: number }>((resolve) => {
          resolveBegin = resolve;
        }),
    );
    const only = [oldVideos()[0]!];
    renderSweep(only);
    fireEvent.click(screen.getByRole("button", { name: /^Sweep, / }));
    fireEvent.click(screen.getByRole("button", { name: "Start sweeping" }));
    fireEvent.click(screen.getByRole("button", { name: "Close Sweep (Esc)" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Sweep" })).toBeNull());
    await act(async () => {
      resolveBegin({ ok: true, finalized: 0 });
      await Promise.resolve();
    });
    await wait(60);
    expect(screen.queryByRole("dialog", { name: "Sweep" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Old pricing table" })).toBeNull();
  });

  it("shows no toast when a start fails after the user closed it", async () => {
    let resolveBegin!: (value: { ok: false; reason: "busy" }) => void;
    beginSweep.mockImplementationOnce(
      () =>
        new Promise<SweepBeginResult>((resolve) => {
          resolveBegin = resolve;
        }),
    );
    const only = [oldVideos()[0]!];
    renderSweep(only);
    fireEvent.click(screen.getByRole("button", { name: /^Sweep, / }));
    fireEvent.click(screen.getByRole("button", { name: "Start sweeping" }));
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Sweep" })).toBeNull());
    await act(async () => {
      resolveBegin({ ok: false, reason: "busy" });
      await Promise.resolve();
    });
    await wait(60);
    expect(screen.queryByRole("dialog", { name: "Sweep" })).toBeNull();
    expect(
      screen.queryByText("Another Sweep is still finishing. Try again in a moment."),
    ).toBeNull();
    expect(getToasts()).toEqual([]);
  });

  it("offers a sticky Undo retry when the undo call rejects", async () => {
    undoSweep.mockRejectedValueOnce(new Error("ipc down"));
    undoSweep.mockResolvedValueOnce({
      ok: true as const,
      batchId: BATCH,
      restored: [{ assetId: "asset-pricing", action: "trash" }],
      failed: [],
    });
    const only = [oldVideos()[0]!];
    renderSweep(only);
    await openDeck(only);
    await decide("ArrowLeft");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await screen.findByText("Sweep finished");
    fireEvent.click(screen.getByRole("button", { name: "Undo all" }));
    expect(await screen.findByText("Sweep couldn't be undone")).toBeInTheDocument();
    expect(screen.queryByText(/no longer available/)).toBeNull();
    const retryToast = getToasts().find((toast) => toast.message === "Sweep couldn't be undone");
    expect(retryToast?.sticky).toBe(true);
    expect(retryToast?.action?.label).toBe("Undo all");
    expect(retryToast?.onDismiss).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: "Undo all" }));
    await waitFor(() => expect(undoSweep).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("Sweep undone")).toBeInTheDocument();
    expect(finalizeSweep).not.toHaveBeenCalled();
  });

  it("dismisses the old result toast after a new open succeeds even when closed mid-open", async () => {
    let resolveBegin!: (value: { ok: true; finalized: number }) => void;
    const only = [oldVideos()[0]!];
    renderSweep(only);
    await openDeck(only);
    await decide("ArrowRight");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await screen.findByText("Sweep finished");
    beginSweep.mockImplementationOnce(
      () =>
        new Promise<{ ok: true; finalized: number }>((resolve) => {
          resolveBegin = resolve;
        }),
    );
    fireEvent.click(screen.getByRole("button", { name: /^Sweep, / }));
    fireEvent.click(screen.getByRole("button", { name: "Start sweeping" }));
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Sweep" })).toBeNull());
    await act(async () => {
      resolveBegin({ ok: true, finalized: 0 });
      await Promise.resolve();
    });
    await wait(60);
    expect(screen.queryByText("Sweep finished")).toBeNull();
    expect(finalizeSweep).not.toHaveBeenCalled();
  });

  it("dismisses a previous Sweep toast after LibrarySweep remounts", async () => {
    const only = [oldVideos()[0]!];
    const { setShown } = renderHarness(only);
    fireEvent.click(screen.getByRole("button", { name: /^Sweep, / }));
    fireEvent.click(screen.getByRole("button", { name: "Start sweeping" }));
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Old pricing table" })).toBeInTheDocument(),
    );
    await decide("ArrowRight");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await screen.findByText("Sweep finished");
    setShown(false);
    expect(screen.getByText("Sweep finished")).toBeInTheDocument();
    setShown(true);
    fireEvent.click(screen.getByRole("button", { name: /^Sweep, / }));
    fireEvent.click(screen.getByRole("button", { name: "Start sweeping" }));
    await waitFor(() => expect(beginSweep).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText("Sweep finished")).toBeNull());
    expect(finalizeSweep).not.toHaveBeenCalled();
  });

  it("reports skipped items when a workspace switch applies the Sweep", async () => {
    applySweep.mockResolvedValueOnce({
      batchId: BATCH,
      applied: [{ assetId: "asset-pricing", action: "keep" }],
      failed: [{ assetId: "asset-checkin", action: "trash", reason: "open-in-editor" }],
    });
    renderSweep(oldVideos());
    await openDeck();
    await decide("ArrowRight");
    await act(async () => {
      for (const flush of switchFlushers()) await flush();
    });
    expect(await screen.findByText("1 capture stayed in the Library")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Quarterly check-in: It's open in an editor. Close it there, then try again.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText("Sweep finished")).toBeNull();
    expect(captureEventMock).toHaveBeenCalledWith(
      "sweep_finished",
      expect.objectContaining({ failed: 1 }),
    );
  });

  it("lets Space activate a focused Inspect button without closing Inspect", async () => {
    renderSweep(oldVideos());
    await openDeck();
    fireEvent.keyDown(window, { key: " " });
    const inspect = await waitFor(() => {
      const area = document.querySelector<HTMLElement>('[data-ui-area="library.sweepInspect"]');
      if (!area) throw new Error("inspect not open");
      return area;
    });
    const keep = within(inspect).getByRole("button", { name: "Keep" });
    keep.focus();
    expect(fireEvent.keyDown(keep, { key: " " })).toBe(true);
    expect(document.querySelector('[data-ui-area="library.sweepInspect"]')).not.toBeNull();
  });

  it("keeps the overlay open on the intro while a filter restart is opening", async () => {
    let resolveBegin!: (value: { ok: true; finalized: number }) => void;
    renderSweep(oldVideos());
    await openDeck();
    beginSweep.mockImplementationOnce(
      () =>
        new Promise<{ ok: true; finalized: number }>((resolve) => {
          resolveBegin = resolve;
        }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Older than 30 days" }));
    expect(screen.getByRole("dialog", { name: "Sweep" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "2 captures to look at" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start sweeping" })).toBeDisabled();
    await act(async () => {
      resolveBegin({ ok: true, finalized: 0 });
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Old pricing table" })).toBeInTheDocument(),
    );
  });

  it("derives the open sheet mode from readiness after sign-in", async () => {
    const only = [oldVideos()[0]!];
    const { rerender } = renderSweep(only, cloudState({ readiness: "signed-out", flagOn: true }));
    await openDeck(only);
    fireEvent.keyDown(window, { key: "ArrowUp" });
    expect(
      await screen.findByRole("heading", { name: "Sign in to use Kaipu Cloud" }),
    ).toBeInTheDocument();
    rerender(
      only,
      cloudState({ readiness: "local-only", flagOn: true, usage: USAGE, capacity: USAGE_VIEW }),
    );
    expect(
      await screen.findByRole("heading", { name: "Favourites live in Kaipu Cloud" }),
    ).toBeInTheDocument();
    rerender(
      only,
      cloudState({
        readiness: "uploads-paused",
        flagOn: true,
        usage: USAGE,
        capacity: USAGE_VIEW,
      }),
    );
    expect(
      await screen.findByRole("heading", { name: "Cloud uploads are paused" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Just mark as favourite" })).toBeInTheDocument();
    rerender(only, cloudState({ readiness: "not-available", flagOn: true }));
    expect(
      await screen.findByRole("heading", { name: "Cloud isn't available" }),
    ).toBeInTheDocument();
    const tight: StorageUsage = {
      ...USAGE,
      capacityBytes: 10 * MB,
      usedBytes: 9 * MB,
      reservedBytes: 0,
      availableBytes: 1 * MB,
    };
    rerender(
      only,
      readyCloud({
        usage: tight,
        capacity: { kind: "usage", usage: tight, staleSince: null, suspended: false },
      }),
    );
    expect(
      await screen.findByRole("heading", { name: "Not enough space in Cloud" }),
    ).toBeInTheDocument();
  });

  it("renders Inspect as a direct overlay child outside the 372px shell", async () => {
    renderSweep(oldVideos());
    await openDeck();
    fireEvent.keyDown(window, { key: " " });
    const inspect = await waitFor(() => {
      const area = document.querySelector<HTMLElement>('[data-ui-area="library.sweepInspect"]');
      if (!area) throw new Error("inspect not open");
      return area;
    });
    expect(inspect.closest('[data-ui-area="library.sweep"]')).toBeNull();
    expect(inspect.parentElement).toBe(screen.getByRole("dialog", { name: "Sweep" }));
  });
});
