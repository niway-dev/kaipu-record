import { useCallback, useEffect, useMemo, useState } from "react";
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
import { useFlag } from "@renderer/features/analytics/use-flag";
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
  auth: AuthStatus;
  authResolved: boolean;
  capacity: CapacityView;
  usage: StorageUsage | null;
  readiness: CloudReadiness;
  /** Effective mode of this workspace; Automatic reads as Manual while transfers are on. */
  uploadMode: UploadMode | null;
  refreshing: boolean;
  refreshQuota(): Promise<void>;
}

export interface CloudTransfersOptions {
  /** First Library item, used by the dev simulator to attach its fake transfer. */
  items?: readonly Pick<LibraryVideo, "assetId" | "id">[];
}

/**
 * The Library's one view of cloud readiness: the feature flag, auth, the account's capacity
 * and the transfer list (real IPC or the DEV simulator), reduced by `cloudReadiness`.
 * With the flag off no capacity or transfer IPC is sent and every new surface stays hidden.
 */
export function useCloudTransfers(options: CloudTransfersOptions = {}): CloudTransfersState {
  const flagOn = useFlag("cloud-uploads");
  const sim = useStorageSimulator();
  const authStore = useAuthStatus();
  const { settings } = useAppSettings();
  const auth = simulatedAuthStatus(authStore.status, sim);
  const simulatedResult = simulatedStorageResult(sim, Date.now());
  const accountKey =
    auth.kind === "signed-in"
      ? auth.userId
      : auth.kind === "unknown"
        ? (auth.lastKnownUserId ?? "unknown")
        : null;
  const storage = useStorageUsage(
    accountKey,
    flagOn && simulatedResult === undefined && accountKey !== null,
  );
  const result = simulatedResult === undefined ? storage.result : simulatedResult;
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

  const target = options.items?.[0];
  const [transfers, setTransfers] = useState<TransferView[]>([]);

  useEffect(() => {
    if (!flagOn) {
      setTransfers([]);
      return;
    }
    if (sim.transfers !== "real") return;
    let live = true;
    void window.electronAPI.subscribeTransfers().then(
      (list) => {
        if (live && list.ok) setTransfers(list.transfers);
      },
      () => undefined,
    );
    const off = window.electronAPI.onTransfersChanged((next) => {
      if (live) setTransfers(next);
    });
    return () => {
      live = false;
      off();
    };
  }, [flagOn, sim.transfers]);

  useEffect(() => {
    if (!flagOn || sim.transfers === "real") return;
    const fake = simulatedTransfers(
      sim,
      target ? [{ assetId: target.assetId, localId: target.id }] : [],
      Date.now(),
    );
    setTransfers(fake ?? []);
  }, [flagOn, sim, target?.assetId, target?.id]);

  const refreshQuota = useCallback(async (): Promise<void> => {
    if (!flagOn || simulatedResult !== undefined || accountKey === null) return;
    await storage.refresh();
  }, [flagOn, simulatedResult, accountKey, storage]);

  return {
    flagOn,
    transfers,
    auth,
    authResolved,
    capacity,
    usage,
    readiness,
    uploadMode,
    refreshing: storage.refreshing,
    refreshQuota,
  };
}

export function uploadFitFor(video: LibraryVideo, usage: StorageUsage | null): UploadFit {
  if (video.kind === "gif") return { kind: "too-big" };
  return uploadFit({ kind: video.kind, fileSizeBytes: video.fileSizeBytes }, usage);
}
