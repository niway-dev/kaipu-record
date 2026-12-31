import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toCapacityView, type CapacityView } from "@kaipu/domain/capacity";
import type { AuthStatus } from "@shared/types/auth";
import type { StorageUsage } from "@shared/types/cloud-storage";
import type { TransferView } from "@shared/types/cloud-transfers";
import type { UploadMode } from "@shared/types";
import {
  cloudReadiness,
  uploadFit,
  type CloudReadiness,
  type UploadFit,
} from "@shared/cloud-transfers-selectors";
import { useCloudUploads } from "@renderer/features/servers/use-server";
import { useAuthStatus } from "@renderer/features/auth/use-auth-status";
import {
  simulatedAuthStatus,
  simulatedStorageResult,
  simulatedTransfers,
  useStorageSimulator,
} from "@renderer/features/storage-cloud/dev-storage-simulator";
import { useStorageUsage } from "@renderer/features/storage-cloud/use-storage-usage";
import { useAppSettings } from "@renderer/pages/settings/use-app-settings";
import type { LibraryVideo } from "@renderer/features/library/types";

export interface CloudTransfersState {
  flagOn: boolean;
  transfers: TransferView[];
  transfersReady: boolean;
  auth: AuthStatus;
  authResolved: boolean;
  capacity: CapacityView;
  usage: StorageUsage | null;
  readiness: CloudReadiness;
  downloadReady: boolean;
  uploadMode: UploadMode | null;
  refreshing: boolean;
  refreshQuota(): Promise<void>;
}

export interface CloudTransfersOptions {
  items?: readonly Pick<LibraryVideo, "assetId" | "id">[];
}

export function useCloudTransfers(options: CloudTransfersOptions = {}): CloudTransfersState {
  const flagOn = useCloudUploads();
  const sim = useStorageSimulator();
  const authStore = useAuthStatus();
  const { settings } = useAppSettings();
  const auth = simulatedAuthStatus(authStore.status, sim);
  const simulatedResult = simulatedStorageResult(sim, Date.now());
  const simulated = simulatedResult !== undefined;
  const accountKey =
    auth.kind === "signed-in"
      ? auth.userId
      : auth.kind === "unknown"
        ? (auth.lastKnownUserId ?? "unknown")
        : null;
  const storage = useStorageUsage(accountKey, flagOn && !simulated && accountKey !== null);
  const result = simulated ? simulatedResult : storage.result;
  const capacity = useMemo(() => toCapacityView(result), [result]);
  const usage = result && (result.kind === "ok" || result.kind === "stale") ? result.usage : null;
  const uploadModeSetting = settings?.uploadMode ?? null;
  const uploadMode: UploadMode | null =
    uploadModeSetting === "automatic" && flagOn ? "manual" : uploadModeSetting;
  const authResolved = authStore.resolved || sim.account !== "real";
  const readiness = cloudReadiness({
    flagOn,
    auth: authResolved ? auth : null,
    uploadMode,
    capacity,
  });
  const authEntitlements =
    auth.kind === "signed-in"
      ? auth.entitlements
      : auth.kind === "unknown"
        ? (auth.entitlements ?? null)
        : null;
  const downloadReady = flagOn && authResolved && authEntitlements?.features.cloudUploads === true;

  const target = options.items?.[0];
  const [transferState, setTransferState] = useState<{
    key: string | null;
    list: TransferView[];
    ready: boolean;
  }>({ key: null, list: [], ready: false });
  const transfers = transferState.key === accountKey ? transferState.list : [];
  const transfersReady = transferState.key === accountKey && transferState.ready;

  useEffect(() => {
    if (!flagOn) {
      setTransferState({ key: accountKey, list: [], ready: true });
      return;
    }
    if (sim.transfers !== "real") return;
    if (accountKey === null) {
      setTransferState({ key: null, list: [], ready: true });
      return;
    }
    setTransferState({ key: accountKey, list: [], ready: false });
    let live = true;
    let sawBroadcast = false;
    void window.electronAPI.subscribeTransfers().then(
      (list) => {
        if (live && !sawBroadcast && list.ok) {
          setTransferState({ key: accountKey, list: list.transfers, ready: true });
        }
      },
      () => {
        if (live) setTransferState({ key: accountKey, list: [], ready: true });
      },
    );
    const off = window.electronAPI.onTransfersChanged((next) => {
      if (!live) return;
      sawBroadcast = true;
      setTransferState({ key: accountKey, list: next, ready: true });
    });
    return () => {
      live = false;
      off();
    };
  }, [flagOn, sim.transfers, accountKey]);

  useEffect(() => {
    if (!flagOn || sim.transfers === "real") return;
    if (auth.kind === "signed-out") {
      setTransferState({ key: accountKey, list: [], ready: true });
      return;
    }
    const fake = simulatedTransfers(
      sim,
      target ? [{ assetId: target.assetId, localId: target.id }] : [],
      Date.now(),
    );
    setTransferState({ key: accountKey, list: fake ?? [], ready: true });
  }, [flagOn, sim, auth.kind, accountKey, target?.assetId, target?.id]);

  const refreshUsage = storage.refresh;
  const refreshQuota = useCallback(async (): Promise<void> => {
    if (!flagOn || simulated || accountKey === null) return;
    await refreshUsage();
  }, [flagOn, simulated, accountKey, refreshUsage]);

  const previousTransfers = useRef<{ accountKey: string | null; ids: Set<string> } | null>(null);
  useEffect(() => {
    const ids = new Set(transfers.map((transfer) => transfer.transferId));
    const previous = previousTransfers.current;
    previousTransfers.current = { accountKey, ids };
    if (
      flagOn &&
      !simulated &&
      previous !== null &&
      previous.accountKey === accountKey &&
      [...previous.ids].some((id) => !ids.has(id))
    ) {
      void refreshQuota();
    }
  }, [transfers, accountKey, flagOn, simulated, refreshQuota]);

  return {
    flagOn,
    transfers,
    transfersReady,
    auth,
    authResolved,
    capacity,
    usage,
    readiness,
    downloadReady,
    uploadMode,
    refreshing: storage.refreshing,
    refreshQuota,
  };
}

export function uploadFitFor(video: LibraryVideo, usage: StorageUsage | null): UploadFit {
  if (video.kind === "gif") return { kind: "too-big" };
  return uploadFit({ kind: video.kind, fileSizeBytes: video.fileSizeBytes }, usage);
}
