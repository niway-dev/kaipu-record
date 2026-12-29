import { app, ipcMain, net } from "electron";
import { IPC_CHANNELS } from "@shared/types";
import type { AuthHandle } from "../../infrastructure/auth-store";
import { appShutdown } from "../../app-shutdown";
import { activeWorkspace, effectiveUploadModeFor, vaultForWorkspace } from "../../workspaces";
import { broadcast, broadcastLibraryChanged, scopedAdmitted } from "../../library";
import { CatalogCache } from "../catalog-cache";
import { fetchStorageUsage } from "../storage-client";
import { cancelUpload, confirmUpload, createUploadIntent } from "./cloud-assets-client";
import { cloudUploadsEnabled, reportCloudUploadsFlag } from "./flag";
import { setUploadHoldSource } from "./holds";
import { CloudTransferService, type TransferSourcePort } from "./transfer-service";
import type { UploadSourceResolution } from "./upload-runner";

function workspaceUploadMode(workspaceId: string): "blocked" | "allowed" {
  return effectiveUploadModeFor(workspaceId) === "local-only" ? "blocked" : "allowed";
}

/** The main side of `TransferSourcePort`: resolves a local item in its workspace on every call. */
function createSourcePort(): TransferSourcePort {
  return {
    async inspect(workspaceId, localId) {
      if (workspaceUploadMode(workspaceId) === "blocked") return { kind: "local-only" };
      const vault = vaultForWorkspace(workspaceId);
      if (!vault) return { kind: "workspace-unavailable" };
      try {
        const item = await vault.describe(localId);
        if (!item) return { kind: "not-found" };
        if (item.metadataIssue) return { kind: "metadata-issue" };
        if (item.kind === "gif") return { kind: "gif" };
        if (item.stillCopying) return { kind: "still-copying" };
        if (item.evicted === "media") return { kind: "evicted" };
        const offloaded = await vault.evictedAmong([item.filePath]);
        if (offloaded.has(item.filePath)) return { kind: "evicted" };
        return { kind: "ok", assetId: item.assetId };
      } catch {
        return { kind: "not-found" };
      }
    },

    async resolve(workspaceId, assetId): Promise<UploadSourceResolution> {
      if (workspaceUploadMode(workspaceId) === "blocked") return { kind: "local-only" };
      const vault = vaultForWorkspace(workspaceId);
      if (!vault) return { kind: "workspace-unavailable" };
      try {
        const id = await vault.resolveAssetId(assetId);
        if (!id) return { kind: "not-found" };
        const item = await vault.describe(id);
        if (!item) return { kind: "not-found" };
        if (item.metadataIssue) return { kind: "metadata-issue" };
        if (item.kind === "gif") return { kind: "gif" };
        if (item.kind !== "recording" && item.kind !== "screenshot") return { kind: "not-found" };
        if (item.stillCopying) return { kind: "still-copying" };
        const thumbnailPath = item.kind === "recording" ? vault.thumbnailPath(id) : null;
        const probes = thumbnailPath ? [item.filePath, thumbnailPath] : [item.filePath];
        const offloaded = await vault.evictedAmong(probes);
        if (item.evicted === "media" || offloaded.has(item.filePath)) {
          return { kind: "evicted" };
        }
        return {
          kind: "ok",
          source: {
            workspaceId,
            assetId: item.assetId,
            localId: id,
            kind: item.kind,
            title: item.title,
            durationSeconds: item.durationSeconds,
            derivedFromAssetId: item.derivedFromAssetId,
            filePath: item.filePath,
            // An offloaded thumbnail is never read (that would download it): upload without it.
            thumbnailPath: thumbnailPath && !offloaded.has(thumbnailPath) ? thumbnailPath : null,
          },
        };
      } catch {
        return { kind: "not-found" };
      }
    },
  };
}

export interface CloudTransferRegistrationDeps {
  auth: AuthHandle;
  serverUrl: string;
  /** Re-fetch the account catalog after a finished upload so the item reads local-and-cloud. */
  refreshCatalog?: () => Promise<unknown>;
}

export interface CloudTransferRegistration {
  service: CloudTransferService;
}

/**
 * Wires the cloud transfer queue to Electron: validates renderer calls, broadcasts the safe list
 * and library changes, installs the item hold and disposes the scheduler on shutdown.
 */
export function registerCloudTransferHandlers(
  deps: CloudTransferRegistrationDeps,
): CloudTransferRegistration {
  const config = { serverUrl: deps.serverUrl };
  const cache = new CatalogCache(app.getPath("userData"));
  const service = new CloudTransferService({
    account: deps.auth.getCurrentAccount,
    onAccountChanged: deps.auth.onAccountChanged,
    flagOn: () => cloudUploadsEnabled(),
    userDataDir: app.getPath("userData"),
    sources: createSourcePort(),
    fetchUsage: (token) => fetchStorageUsage(config, token),
    assets: {
      createUploadIntent: (token, input) => createUploadIntent(config, token, input),
      confirmUpload: (token, assetId, revisionId) =>
        confirmUpload(config, token, assetId, revisionId),
      cancelUpload: (token, assetId, revisionId) =>
        cancelUpload(config, token, assetId, revisionId),
    },
    isInCloud: async (userId, assetId) => {
      const entries = await cache.read(userId);
      return entries?.some((entry) => entry.assetId === assetId) ?? false;
    },
    isOnline: () => net.isOnline(),
    onTransfersChanged: () => {
      broadcast(IPC_CHANNELS.transfersChanged, service.snapshot());
    },
    onLibraryChanged: () => broadcastLibraryChanged(),
    onUploadFinished: async () => {
      try {
        await deps.refreshCatalog?.();
      } catch {
        // The catalog refresh is best-effort; the upload itself succeeded.
      }
      broadcastLibraryChanged();
    },
    log: (message, error) => console.error(message, error),
  });

  setUploadHoldSource({
    isUploading: (workspaceId, id, assetId) => service.isUploading(workspaceId, id, assetId),
  });

  ipcMain.on(IPC_CHANNELS.cloudUploadsFlag, (_event, enabled: unknown) => {
    reportCloudUploadsFlag(enabled === true);
    service.onFlagChanged();
  });
  ipcMain.handle(IPC_CHANNELS.transfersSubscribe, () => service.subscribe());
  ipcMain.handle(
    IPC_CHANNELS.transfersEnqueueUpload,
    scopedAdmitted("library", (localId: unknown, assetId: unknown) =>
      service.enqueueUpload({
        workspaceId: activeWorkspace().id,
        localId,
        assetId,
      }),
    ),
  );
  ipcMain.handle(IPC_CHANNELS.transfersCancel, (_event, transferId: unknown) =>
    service.cancel(transferId),
  );
  ipcMain.handle(IPC_CHANNELS.transfersRetry, (_event, transferId: unknown) =>
    service.retry(transferId),
  );
  ipcMain.handle(IPC_CHANNELS.transfersRetryAllPending, () => service.retryAllPending());
  ipcMain.handle(IPC_CHANNELS.transfersClearFinished, () => service.clearFinished());

  appShutdown.register({
    name: "cloud transfers",
    dispose: () => {
      service.dispose();
      setUploadHoldSource(null);
    },
  });

  return { service };
}
