import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryItem } from "@shared/types/library-item";
import type { TransferView } from "@shared/types/cloud-transfers";
import type { StorageUsage } from "@shared/types/cloud-storage";
import type { CapacityView } from "@kaipu/domain/capacity";
import type { CloudReadiness } from "@shared/cloud-transfers-selectors";
import { DEFAULT_SETTINGS } from "@shared/types";
import { dismissToast, getToasts } from "@renderer/ui/toast-store";
import { LibraryDetailPage } from "./library-detail-page";

const probe = vi.hoisted(() =>
  vi.fn(async () => ({
    width: 2560,
    height: 1440,
    durationSec: 78,
    fps: 30,
    hasAudio: true,
    sampleRate: 48000,
  })),
);
vi.mock("@renderer/features/video-editor/export/probe-source", () => ({ probeSource: probe }));
vi.mock("@renderer/features/workspaces/synced-library", () => ({
  useSyncedLibrary: () => false,
}));
vi.mock("@renderer/features/workspaces/workspaces-context", () => ({
  useOptionalWorkspaces: () => ({ active: { id: "ws-1" } }),
}));

const videosState = vi.hoisted(() => ({ items: [] as LibraryItem[] }));
vi.mock("@renderer/features/library/hooks/use-local-library", () => ({
  useLocalLibrary: () => ({
    videos: videosState.items.map((item) => ({
      id: item.local?.id ?? null,
      assetId: item.assetId,
      kind: item.kind,
      title: item.title,
      createdAt: item.createdAt,
      durationSeconds: item.durationSeconds,
      fileSizeBytes: item.local?.sizeBytes ?? item.cloud?.sizeBytes ?? 0,
      cloudSizeBytes: item.cloud?.sizeBytes ?? null,
      thumbnailUrl: item.local?.thumbnailUrl ?? null,
      availability: item.availability,
      comparison: item.comparison,
      editing: item.editing,
      transfer: item.transfer,
      derivedFromAssetId: item.derivedFromAssetId,
      sourceVideoAssetId: item.sourceVideoAssetId,
      sourceTimeSeconds: item.sourceTimeSeconds,
      editSavedAt: item.editSavedAt,
      editExportedSavedAt: item.editExportedSavedAt,
      transcribedAt: item.transcribedAt,
      tagIds: item.local?.tagIds ?? [],
      gif: null,
      export: null,
      capture: item.capture,
      webcam: item.local?.webcam ?? null,
      thumbnailNeedsWebcam: false,
    })),
    isLoading: false,
    hasError: false,
    refresh: vi.fn(),
    rename: vi.fn(),
    setTags: vi.fn(),
    remove: vi.fn(async () => true),
    removeNow: vi.fn(async () => true),
    reveal: vi.fn(),
    removeLocalCopy: vi.fn(async () => ({ ok: true as const })),
  }),
}));
vi.mock("@renderer/features/library/hooks/use-tags", () => ({
  useTags: () => ({ tags: [], byId: new Map(), loaded: true }),
  resolveTags: () => [],
}));
vi.mock("@renderer/pages/settings/use-app-settings", () => ({
  useAppSettings: () => ({
    settings: { ...DEFAULT_SETTINGS, showRecordingSavedCard: false },
    update: vi.fn(),
  }),
}));

const USAGE: StorageUsage = {
  capacityBytes: 250_000_000,
  usedBytes: 100_000_000,
  reservedBytes: 0,
  availableBytes: 150_000_000,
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

const cloudState = vi.hoisted(() => ({
  current: {
    flagOn: false,
    transfers: [] as TransferView[],
    transfersReady: true,
    auth: { kind: "signed-in" as const, userId: "u1", email: "a@b", name: "A", entitlements: {} },
    authResolved: true,
    capacity: { kind: "loading" } as CapacityView,
    usage: null as StorageUsage | null,
    readiness: "flag-off" as CloudReadiness,
    downloadReady: true,
    uploadMode: "manual" as "manual" | "local-only" | "automatic" | null,
    refreshing: false,
    refreshQuota: vi.fn(async () => {}),
  },
}));
vi.mock("@renderer/features/transfers/use-cloud-transfers", async (importActual) => {
  const actual =
    await importActual<typeof import("@renderer/features/transfers/use-cloud-transfers")>();
  return { ...actual, useCloudTransfers: () => cloudState.current };
});

const commands = vi.hoisted(() => ({
  upload: vi.fn(async () => ({ ok: true as const, transferId: "t1" })),
  download: vi.fn(async () => ({ ok: true as const, transferId: "t2" })),
  cancel: vi.fn(async () => ({ ok: true as const })),
  retry: vi.fn(async () => ({ ok: true as const })),
  retryAllPending: vi.fn(async () => ({ ok: true as const })),
  clearFinished: vi.fn(async () => ({ ok: true as const })),
  switchManual: vi.fn(async (): Promise<boolean> => true),
}));
vi.mock("@renderer/features/transfers/use-transfer-commands", () => ({
  useTransferCommands: () => commands,
}));

const localItem: LibraryItem = {
  assetId: "asset-local",
  kind: "recording",
  title: "Local clip",
  createdAt: 2000,
  durationSeconds: 45,
  derivedFromAssetId: null,
  sourceVideoAssetId: null,
  sourceTimeSeconds: null,
  editSavedAt: null,
  editExportedSavedAt: null,
  transcribedAt: null,
  local: {
    id: "local",
    assetId: "asset-local",
    kind: "recording",
    title: "Local clip",
    filePath: "/vault/local.mp4",
    createdAt: 2000,
    sizeBytes: 100_000_000,
    durationSeconds: 45,
    thumbnailUrl: null,
    derivedFromAssetId: null,
    sourceVideoAssetId: null,
    sourceTimeSeconds: null,
    contentSha256: "abc",
  },
  cloud: null,
  availability: "local",
  transfer: { state: "idle" },
  comparison: "pending",
  editing: "project-available",
  sharing: "private",
  capture: null,
};

const cloudOnlyItem: LibraryItem = {
  ...localItem,
  assetId: "asset-cloud",
  title: "Cloud clip",
  local: null,
  cloud: {
    assetId: "asset-cloud",
    kind: "recording",
    title: "Cloud clip",
    revisionId: "r1",
    contentType: "video/mp4",
    sizeBytes: 100_000_000,
    contentSha256: "hash",
    durationSeconds: 45,
    hasThumbnail: false,
    derivedFromAssetId: null,
    autoUploadExcluded: false,
    createdAt: 2000,
    lastVerifiedAt: 5,
    lastSeenLocalId: null,
  },
  availability: "cloud",
  comparison: "same",
  editing: "needs-source",
};

const localChangesItem: LibraryItem = {
  ...localItem,
  assetId: "asset-changed",
  title: "Changed clip",
  cloud: {
    ...cloudOnlyItem.cloud!,
    assetId: "asset-changed",
    title: "Changed clip",
  },
  availability: "local-and-cloud",
  comparison: "local-changes",
};

function transfer(overrides: Partial<TransferView>): TransferView {
  return {
    transferId: "00000000-0000-4000-8000-000000000001",
    direction: "upload",
    assetId: "asset-local",
    localId: "local",
    workspaceId: "ws-1",
    state: "uploading",
    progress: { sentBytes: 50_000_000, totalBytes: 100_000_000 },
    error: null,
    missingBytes: null,
    attempts: 0,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  };
}

function setCloud(overrides: Partial<typeof cloudState.current> = {}) {
  const flagOn = overrides.flagOn ?? true;
  cloudState.current = {
    flagOn,
    transfers: [],
    transfersReady: true,
    auth: { kind: "signed-in", userId: "u1", email: "a@b", name: "A", entitlements: {} } as never,
    authResolved: true,
    capacity: USAGE_VIEW,
    usage: USAGE,
    readiness: flagOn ? "ready" : "flag-off",
    downloadReady: flagOn,
    uploadMode: "manual",
    refreshing: false,
    refreshQuota: vi.fn(async () => {}),
    ...overrides,
  };
}

function renderDetail(item: LibraryItem) {
  videosState.items = [item];
  const router = createMemoryRouter(
    [
      { path: "/library/:assetId", element: <LibraryDetailPage /> },
      { path: "/library", element: <div>library-page</div> },
      { path: "/sign-in", element: <div>sign-in-page</div> },
    ],
    { initialEntries: [`/library/${item.assetId}`] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

beforeEach(() => {
  for (const fn of Object.values(commands)) fn.mockClear();
  setCloud();
});

afterEach(() => {
  for (const toast of getToasts()) dismissToast(toast.id);
  vi.clearAllMocks();
});

async function loaded(): Promise<void> {
  await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());
}

describe("LibraryDetailPage cloud actions", () => {
  it("flag off: offers no cloud actions and keeps the old local-changes note", async () => {
    setCloud({ flagOn: false });
    renderDetail(localChangesItem);
    await loaded();
    expect(screen.queryByRole("button", { name: /Upload/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /Download/i })).toBeNull();
    expect(screen.getByText("Local changes · the cloud copy has not changed")).toBeInTheDocument();
  });

  it("manual ready: local changes read 'not in cloud' and no re-upload is offered", async () => {
    renderDetail(localChangesItem);
    await loaded();
    expect(screen.getByText("Local changes not in cloud")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Upload" })).toBeNull();
  });

  it("manual ready on a local item shows Upload and calls the command", async () => {
    renderDetail(localItem);
    await loaded();
    fireEvent.click(await screen.findByRole("button", { name: "Upload" }));
    expect(commands.upload).toHaveBeenCalledWith("local", "asset-local");
  });

  it("local only shows Upload to cloud… and switches this workspace to Manual after confirming", async () => {
    setCloud({ readiness: "local-only", uploadMode: "local-only" });
    renderDetail(localItem);
    await loaded();
    expect(screen.queryByRole("button", { name: "Upload" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Upload to cloud…" }));
    expect(
      await screen.findByRole("heading", { name: "Switch to Manual upload?" }),
    ).toBeInTheDocument();
    expect(commands.upload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Switch to Manual" }));
    await waitFor(() => expect(commands.switchManual).toHaveBeenCalledWith("ws-1"));
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: "Switch to Manual upload?" })).toBeNull(),
    );
  });

  it("keeps the dialog open when switching to Manual fails", async () => {
    commands.switchManual.mockResolvedValueOnce(false);
    setCloud({ readiness: "local-only", uploadMode: "local-only" });
    renderDetail(localItem);
    await loaded();
    const switchButton = screen.getByRole("button", { name: "Upload to cloud…" });
    expect(switchButton).toHaveAttribute("aria-label", "Upload to cloud…");
    expect(switchButton).toHaveAttribute("title", "Upload to cloud…");
    fireEvent.click(switchButton);
    const heading = await screen.findByRole("heading", { name: "Switch to Manual upload?" });
    fireEvent.click(screen.getByRole("button", { name: "Switch to Manual" }));
    await waitFor(() => expect(commands.switchManual).toHaveBeenCalledWith("ws-1"));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Switch to Manual" })).not.toBeDisabled(),
    );
    expect(heading).toBeInTheDocument();
    expect(commands.upload).not.toHaveBeenCalled();
  });

  it("Download works in every mode for a cloud-only item", async () => {
    setCloud({ readiness: "local-only", uploadMode: "local-only" });
    renderDetail(cloudOnlyItem);
    await loaded();
    const download = await screen.findByRole("button", { name: "Download" });
    expect(download).toHaveAttribute("aria-label", "Download");
    expect(download).toHaveAttribute("title", "Download");
    fireEvent.click(download);
    expect(commands.download).toHaveBeenCalledWith("asset-cloud");
  });

  it("keeps Download when the capacity query is unknown for a verified account", async () => {
    setCloud({
      readiness: "unknown",
      downloadReady: true,
      capacity: { kind: "error" },
      usage: null,
    });
    renderDetail(cloudOnlyItem);
    await loaded();
    expect(await screen.findByRole("button", { name: "Download" })).toBeInTheDocument();
  });

  it("shows Cancel and the state line during a running upload", async () => {
    setCloud({ transfers: [transfer({ state: "uploading" })] });
    renderDetail(localItem);
    await loaded();
    expect(screen.getByRole("status")).toHaveTextContent("Uploading 50%");
    fireEvent.click(screen.getByRole("button", { name: "Cancel upload" }));
    expect(commands.cancel).toHaveBeenCalledWith("00000000-0000-4000-8000-000000000001");
  });

  it("shows Retry and Cancel for a failed upload", async () => {
    setCloud({
      transfers: [
        transfer({
          state: "failed",
          error: "quota-exceeded",
          missingBytes: 50_000_000,
          progress: null,
        }),
      ],
    });
    renderDetail(localItem);
    await loaded();
    expect(screen.getByRole("status")).toHaveTextContent("Free up 50 MB to continue");
    fireEvent.click(screen.getByRole("button", { name: "Retry upload" }));
    expect(commands.retry).toHaveBeenCalledWith("00000000-0000-4000-8000-000000000001");
    expect(screen.getByRole("button", { name: "Cancel upload" })).toBeInTheDocument();
  });

  it("blocks an upload that does not fit with the missing bytes", async () => {
    const usage: StorageUsage = {
      ...USAGE,
      usedBytes: 200_000_000,
      reservedBytes: 40_000_000,
      availableBytes: 10_000_000,
    };
    setCloud({
      usage,
      capacity: { kind: "usage", usage, staleSince: null, suspended: false },
    });
    renderDetail(localItem);
    await loaded();
    const upload = await screen.findByRole("button", { name: "Upload" });
    expect(upload).toBeDisabled();
    expect(upload).toHaveAttribute("title", "Free up 90 MB to continue");
  });
});
