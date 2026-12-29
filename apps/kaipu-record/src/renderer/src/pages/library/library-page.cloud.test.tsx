import { fireEvent, render, screen, within } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryVideo } from "@renderer/features/library/types";
import type { TransferView } from "@shared/types/cloud-transfers";
import type { StorageUsage } from "@shared/types/cloud-storage";
import type { CapacityView } from "@kaipu/domain/capacity";
import type { CloudReadiness } from "@shared/cloud-transfers-selectors";
import { LibraryPage } from "./library-page";

const flagState = vi.hoisted(() => ({ on: false }));
vi.mock("@renderer/features/analytics/use-flag", () => ({
  useFlag: (name: string) => (name === "cloud-uploads" ? flagState.on : false),
}));

const videosState = vi.hoisted(() => ({ videos: [] as LibraryVideo[] }));
vi.mock("@renderer/features/library/hooks/use-local-library", () => ({
  useLocalLibrary: () => ({
    videos: videosState.videos,
    isLoading: false,
    isRefreshing: false,
    isCheckingFolder: false,
    hasError: false,
    refresh: vi.fn(),
    sync: vi.fn(),
    remove: vi.fn(async () => true),
    removeNow: vi.fn(async () => true),
    setTags: vi.fn(),
  }),
}));
vi.mock("@renderer/features/library/hooks/use-tags", () => ({
  useTags: () => ({ tags: [], byId: new Map(), loaded: true }),
  resolveTags: () => [],
}));
vi.mock("@renderer/features/editor/open-in-editor", () => ({
  useOpenInEditor: () => ({ openItem: vi.fn() }),
  canOpenInEditor: () => false,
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
  switchManual: vi.fn(async () => true),
}));
vi.mock("@renderer/features/transfers/use-transfer-commands", () => ({
  useTransferCommands: () => commands,
}));

const base: LibraryVideo = {
  id: "local",
  assetId: "asset-local",
  kind: "recording",
  title: "Local clip",
  createdAt: 1,
  durationSeconds: 10,
  fileSizeBytes: 100_000_000,
  cloudSizeBytes: null,
  thumbnailUrl: null,
  availability: "local",
  comparison: "pending",
  editing: "project-available",
  transfer: { state: "idle" },
  derivedFromAssetId: null,
  sourceVideoAssetId: null,
  sourceTimeSeconds: null,
  editSavedAt: null,
  editExportedSavedAt: null,
  transcribedAt: null,
};

const CLOUD_ONLY: LibraryVideo = {
  ...base,
  id: null,
  assetId: "asset-cloud",
  title: "Cloud clip",
  availability: "cloud",
  comparison: "same",
  cloudSizeBytes: 100_000_000,
  fileSizeBytes: 100_000_000,
};

const UPLOADING: LibraryVideo = {
  ...base,
  id: "up",
  assetId: "asset-up",
  title: "Uploading clip",
  transfer: { state: "uploading", progress: { sentBytes: 50_000_000, totalBytes: 100_000_000 } },
};

function makeTransfer(overrides: Partial<TransferView>): TransferView {
  return {
    transferId: "00000000-0000-4000-8000-000000000001",
    direction: "upload",
    assetId: "asset-up",
    localId: "up",
    workspaceId: "w1",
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
  cloudState.current = {
    flagOn: true,
    transfers: [],
    transfersReady: true,
    auth: {
      kind: "signed-in",
      userId: "u1",
      email: "a@b",
      name: "A",
      entitlements: { features: { cloudUploads: true } },
    } as never,
    authResolved: true,
    capacity: USAGE_VIEW,
    usage: USAGE,
    readiness: "ready",
    downloadReady: true,
    uploadMode: "manual",
    refreshing: false,
    refreshQuota: vi.fn(async () => {}),
    ...overrides,
  };
  flagState.on = cloudState.current.flagOn;
}

function renderLibrary() {
  const router = createMemoryRouter(
    [
      { path: "/library", element: <LibraryPage /> },
      { path: "/library/:assetId", element: <div>detail-page</div> },
      { path: "/sign-in", element: <div>sign-in-page</div> },
    ],
    { initialEntries: ["/library"] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

const card = (title: string): HTMLElement =>
  screen.getByText(title, { selector: "p" }).closest("[role='button']")!;

beforeEach(() => {
  videosState.videos = [base, CLOUD_ONLY, UPLOADING];
  setCloud({ flagOn: false, readiness: "flag-off", capacity: { kind: "loading" }, usage: null });
  for (const fn of Object.values(commands)) fn.mockClear();
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("LibraryPage cloud transfers", () => {
  it("flag off: looks exactly as before - no quota, transfers button, cloud actions or transfer line", () => {
    renderLibrary();
    expect(screen.queryByRole("button", { name: /transfers/i })).toBeNull();
    expect(document.querySelector('[data-ui-area="library.quota"]')).toBeNull();
    expect(screen.queryByRole("button", { name: "Upload" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Download" })).toBeNull();
    expect(screen.queryByText(/Uploading 50%/)).toBeNull();
    expect(screen.queryByText("Transfer failed")).toBeNull();
    expect(within(card("Local clip")).getByText("Local")).toBeInTheDocument();
    expect(within(card("Cloud clip")).getByText("Cloud")).toBeInTheDocument();
  });

  it("flag on: shows quota, transfers badge, Upload and Download actions and the active transfer line", () => {
    setCloud({
      transfers: [
        makeTransfer({ state: "uploading" }),
        makeTransfer({
          transferId: "00000000-0000-4000-8000-000000000002",
          assetId: "asset-extra",
          localId: "extra",
          state: "failed",
          error: "network",
        }),
      ],
    });
    renderLibrary();
    expect(document.querySelector('[data-ui-area="library.quota"]')).not.toBeNull();
    expect(screen.getByText("100 MB of 250 MB used")).toBeInTheDocument();
    const transfers = screen.getByRole("button", { name: /Transfers/ });
    expect(transfers).toHaveTextContent("2");
    expect(screen.getByText("Uploading 50%")).toBeInTheDocument();
    expect(within(card("Uploading clip")).getByText("Local")).toBeInTheDocument();
    const upload = screen.getByRole("button", { name: "Upload" });
    const download = screen.getByRole("button", { name: "Download" });
    fireEvent.click(upload);
    fireEvent.click(download);
    expect(commands.upload).toHaveBeenCalledWith("local", "asset-local");
    expect(commands.download).toHaveBeenCalledWith("asset-cloud");
  });

  it("shows a queued download as a download on the card, not an upload", () => {
    setCloud({
      transfers: [
        makeTransfer({
          assetId: "asset-cloud",
          localId: null,
          direction: "download",
          state: "queued",
          progress: null,
        }),
      ],
    });
    renderLibrary();
    expect(screen.getByText("Waiting to download")).toBeInTheDocument();
    expect(screen.queryByText("Waiting to upload")).toBeNull();
  });

  it("local only: no row Upload, Download still offered", () => {
    setCloud({ readiness: "local-only", uploadMode: "local-only" });
    renderLibrary();
    expect(screen.queryByRole("button", { name: "Upload" })).toBeNull();
    expect(screen.getByRole("button", { name: "Download" })).toBeInTheDocument();
  });

  it("keeps Download when the capacity query is unknown for a verified account", () => {
    setCloud({
      readiness: "unknown",
      downloadReady: true,
      capacity: { kind: "error" },
      usage: null,
    });
    renderLibrary();
    expect(screen.getByRole("button", { name: "Download" })).toBeInTheDocument();
  });

  it("blocks an upload that does not fit and says how much to free", () => {
    setCloud({
      usage: {
        ...USAGE,
        usedBytes: 200_000_000,
        reservedBytes: 40_000_000,
        availableBytes: 10_000_000,
      },
      capacity: {
        kind: "usage",
        usage: {
          ...USAGE,
          usedBytes: 200_000_000,
          reservedBytes: 40_000_000,
          availableBytes: 10_000_000,
        },
        staleSince: null,
        suspended: false,
      },
    });
    renderLibrary();
    const upload = screen.getByRole("button", { name: "Upload" });
    expect(upload).toBeDisabled();
    expect(upload).toHaveAttribute("title", "Free up 90 MB to continue");
    expect(commands.upload).not.toHaveBeenCalled();
  });

  it("opens the non-modal transfers panel from the header and wires its controls", async () => {
    setCloud({
      transfers: [
        makeTransfer({
          assetId: "asset-local",
          localId: "local",
          state: "failed",
          error: "quota-exceeded",
          missingBytes: 50_000_000,
        }),
      ],
    });
    renderLibrary();
    fireEvent.click(screen.getByRole("button", { name: /Transfers/ }));
    const panel = await screen.findByRole("dialog", { name: "Transfers" });
    expect(panel).toHaveAttribute("aria-modal", "false");
    expect(within(panel).getByText("Local clip")).toBeInTheDocument();
    expect(within(panel).getByRole("status")).toHaveTextContent("Free up 50 MB to continue");
    fireEvent.click(within(panel).getByRole("button", { name: "Retry" }));
    fireEvent.click(within(panel).getByRole("button", { name: "Cancel" }));
    fireEvent.click(within(panel).getByRole("button", { name: "Retry pending transfers" }));
    fireEvent.click(within(panel).getByRole("button", { name: "Clear finished" }));
    expect(commands.retry).toHaveBeenCalledWith("00000000-0000-4000-8000-000000000001");
    expect(commands.cancel).toHaveBeenCalledWith("00000000-0000-4000-8000-000000000001");
    expect(commands.retryAllPending).toHaveBeenCalledOnce();
    expect(commands.clearFinished).toHaveBeenCalledOnce();
  });
});
