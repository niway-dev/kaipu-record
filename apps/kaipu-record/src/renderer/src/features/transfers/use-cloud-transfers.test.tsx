import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthStatus } from "@shared/types/auth";
import type { StorageUsage } from "@shared/types/cloud-storage";
import type { TransferListResult, TransferView } from "@shared/types/cloud-transfers";
import { writeStorageSimulator } from "@renderer/features/storage-cloud/dev-storage-simulator";
import { useCloudTransfers } from "./use-cloud-transfers";

const flagState = vi.hoisted(() => ({ on: false }));
vi.mock("@renderer/features/analytics/use-flag", () => ({
  useFlag: (name: string) => (name === "cloud-uploads" ? flagState.on : false),
}));

const authState = vi.hoisted(() => ({ current: { kind: "signed-out" } as AuthStatus }));
vi.mock("@renderer/features/auth/use-auth-status", () => ({
  useAuthStatus: () => ({ status: authState.current, resolved: true }),
}));

const settingsState = vi.hoisted(() => ({
  current: { uploadMode: "manual" as "manual" | "local-only" | "automatic" | null },
}));
vi.mock("@renderer/pages/settings/use-app-settings", () => ({
  useAppSettings: () => ({ settings: settingsState.current, update: vi.fn() }),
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

const TRANSFER: TransferView = {
  transferId: "00000000-0000-4000-8000-000000000001",
  direction: "upload",
  assetId: "asset-1",
  localId: "clip",
  workspaceId: "w1",
  state: "uploading",
  progress: { sentBytes: 50, totalBytes: 100 },
  error: null,
  missingBytes: null,
  attempts: 0,
  createdAt: 1,
  updatedAt: 1,
};

const SIGNED_IN: AuthStatus = {
  kind: "signed-in",
  userId: "u1",
  email: "a@b",
  name: "A",
  entitlements: {
    plan: "free",
    status: "active",
    currentPeriodEnd: null,
    features: { watermarkRemoval: false, cloudUploads: true, cloudStorageBytes: 250_000_000 },
  },
};
const OTHER_ACCOUNT: AuthStatus = { ...SIGNED_IN, userId: "u2", email: "b@c" };
const TRANSFER_B: TransferView = {
  ...TRANSFER,
  transferId: "00000000-0000-4000-8000-000000000002",
  assetId: "asset-2",
};

let broadcast: ((transfers: TransferView[]) => void) | null = null;

beforeEach(() => {
  flagState.on = false;
  authState.current = SIGNED_IN;
  settingsState.current = { uploadMode: "manual" };
  broadcast = null;
  writeStorageSimulator({ account: "real", capacity: "real", transfers: "real" });
  window.electronAPI.getStorageUsage = vi.fn(async () => ({
    kind: "ok" as const,
    usage: USAGE,
    fetchedAt: 1,
  }));
  window.electronAPI.subscribeTransfers = vi.fn(async () => ({
    ok: true as const,
    transfers: [TRANSFER],
  }));
  window.electronAPI.onTransfersChanged = (listener) => {
    broadcast = listener;
    return () => {};
  };
});

describe("useCloudTransfers", () => {
  it("flag off: sends no capacity or transfer IPC and reads flag-off", () => {
    const { result } = renderHook(() => useCloudTransfers());
    expect(result.current.flagOn).toBe(false);
    expect(result.current.readiness).toBe("flag-off");
    expect(result.current.transfers).toEqual([]);
    expect(window.electronAPI.getStorageUsage).not.toHaveBeenCalled();
    expect(window.electronAPI.subscribeTransfers).not.toHaveBeenCalled();
  });

  it("flag on: loads capacity and transfers and reduces them to ready", async () => {
    flagState.on = true;
    const { result } = renderHook(() => useCloudTransfers());
    await waitFor(() => expect(result.current.readiness).toBe("ready"));
    await waitFor(() => expect(result.current.transfers).toEqual([TRANSFER]));
    expect(result.current.usage).toEqual(USAGE);
    expect(window.electronAPI.getStorageUsage).toHaveBeenCalled();
    expect(window.electronAPI.subscribeTransfers).toHaveBeenCalled();
  });

  it("flag on: a saved Automatic reads as Manual (ready)", async () => {
    flagState.on = true;
    settingsState.current = { uploadMode: "automatic" };
    const { result } = renderHook(() => useCloudTransfers());
    await waitFor(() => expect(result.current.readiness).toBe("ready"));
    expect(result.current.uploadMode).toBe("manual");
  });

  it("flag on: signed-out shows no transfers even when subscribe would return some", async () => {
    flagState.on = true;
    authState.current = { kind: "signed-out" };
    const { result } = renderHook(() => useCloudTransfers());
    await act(async () => {});
    expect(result.current.transfers).toEqual([]);
    expect(window.electronAPI.subscribeTransfers).not.toHaveBeenCalled();
  });

  it("resubscribes on account switch and shows only the new account's transfers", async () => {
    flagState.on = true;
    window.electronAPI.subscribeTransfers = vi
      .fn<() => Promise<TransferListResult>>()
      .mockResolvedValueOnce({ ok: true, transfers: [TRANSFER] })
      .mockResolvedValueOnce({ ok: true, transfers: [TRANSFER_B] });
    const { result, rerender } = renderHook(() => useCloudTransfers());
    await waitFor(() => expect(result.current.transfers).toEqual([TRANSFER]));

    authState.current = OTHER_ACCOUNT;
    rerender();
    expect(result.current.transfers).toEqual([]);
    await waitFor(() => expect(result.current.transfers).toEqual([TRANSFER_B]));
    expect(window.electronAPI.subscribeTransfers).toHaveBeenCalledTimes(2);
    expect(window.electronAPI.getStorageUsage).toHaveBeenCalledTimes(2);
  });

  it("keeps download eligibility when the capacity query fails", async () => {
    flagState.on = true;
    window.electronAPI.getStorageUsage = vi.fn(async () => ({ kind: "error" as const }));
    const { result } = renderHook(() => useCloudTransfers());
    await waitFor(() => expect(result.current.readiness).toBe("unknown"));
    expect(result.current.downloadReady).toBe(true);
  });

  it("a late subscribe answer does not overwrite a newer broadcast", async () => {
    flagState.on = true;
    let resolveSubscribe!: (value: TransferListResult) => void;
    window.electronAPI.subscribeTransfers = vi.fn<() => Promise<TransferListResult>>(
      () => new Promise((resolve) => (resolveSubscribe = resolve)),
    );
    const { result } = renderHook(() => useCloudTransfers());
    await waitFor(() => expect(broadcast).not.toBeNull());
    act(() => broadcast?.([TRANSFER_B]));
    await act(async () => {
      resolveSubscribe({ ok: true, transfers: [TRANSFER] });
    });
    expect(result.current.transfers).toEqual([TRANSFER_B]);
  });

  it("refreshes usage when a transfer leaves the list after completing or cancelling", async () => {
    flagState.on = true;
    const { result } = renderHook(() => useCloudTransfers());
    await waitFor(() => expect(result.current.transfers).toEqual([TRANSFER]));
    await waitFor(() => expect(window.electronAPI.getStorageUsage).toHaveBeenCalledTimes(1));

    act(() => broadcast?.([]));
    await waitFor(() => expect(window.electronAPI.getStorageUsage).toHaveBeenCalledTimes(2));
  });

  it("dev simulator: forces a verified account, 75 % capacity and an uploading transfer without IPC", async () => {
    flagState.on = true;
    writeStorageSimulator({
      account: "signed-in",
      capacity: "three-quarters",
      transfers: "uploading",
    });
    const { result } = renderHook(() =>
      useCloudTransfers({ items: [{ assetId: "asset-1", id: "clip" }] }),
    );
    await waitFor(() => expect(result.current.usage).not.toBeNull());
    expect(result.current.readiness).toBe("ready");
    expect(result.current.usage?.usedBytes).toBe(180_000_000);
    expect(result.current.transfers).toHaveLength(1);
    expect(result.current.transfers[0]?.state).toBe("uploading");
    expect(window.electronAPI.subscribeTransfers).not.toHaveBeenCalled();
  });
});
