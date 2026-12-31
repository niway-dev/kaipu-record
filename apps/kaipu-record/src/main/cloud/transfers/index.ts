// Rationale and contracts: features/cloud-transfers.md
import { ipcMain, net } from "electron";
import { IPC_CHANNELS } from "@shared/types";
import type { AuthHandle } from "../../infrastructure/auth-store";
import { appShutdown } from "../../app-shutdown";
import { activeWorkspace, effectiveUploadModeFor, uploadVaultForWorkspace } from "../../workspaces";
import { broadcast, broadcastLibraryChanged, scopedAdmitted } from "../../library";
import { CatalogCache } from "../catalog-cache";
import { fetchStorageUsage } from "../storage-client";
import {
  cancelUpload,
  confirmUpload,
  createUploadIntent,
  downloadUrl,
} from "./cloud-assets-client";
import { cloudUploadsEnabled, reportCloudUploadsFlag } from "./flag";
import { setUploadHoldSource } from "./holds";
import { createDownloadSourcePort } from "./download-source-port";
import { createSourcePort } from "./source-port";
import { CloudTransferService } from "./transfer-service";

export interface CloudTransferRegistrationDeps {
  auth: AuthHandle;
  serverUrl: string;
  /** The server's folder: its queue and caches live there (features/server-profiles). */
  directory: string;
  refreshCatalog?: () => Promise<unknown>;
  cache?: CatalogCache;
}

export interface CloudTransferRegistration {
  service: CloudTransferService;
}

export function registerCloudTransferHandlers(
  deps: CloudTransferRegistrationDeps,
): CloudTransferRegistration {
  const config = { serverUrl: deps.serverUrl };
  const cache = deps.cache ?? new CatalogCache(deps.directory);
  const service = new CloudTransferService({
    account: deps.auth.getCurrentAccount,
    onAccountChanged: deps.auth.onAccountChanged,
    flagOn: () => cloudUploadsEnabled(),
    userDataDir: deps.directory,
    sources: createSourcePort({
      uploadMode: effectiveUploadModeFor,
      resolveVault: uploadVaultForWorkspace,
    }),
    downloads: createDownloadSourcePort({
      resolveVault: uploadVaultForWorkspace,
      catalog: () => cache,
    }),
    fetchUsage: (token) => fetchStorageUsage(config, token),
    assets: {
      createUploadIntent: (token, input) => createUploadIntent(config, token, input),
      confirmUpload: (token, assetId, revisionId) =>
        confirmUpload(config, token, assetId, revisionId),
      cancelUpload: (token, assetId, revisionId) =>
        cancelUpload(config, token, assetId, revisionId),
      downloadUrl: (token, assetId) => downloadUrl(config, token, assetId),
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
      } catch {}
      broadcastLibraryChanged();
    },
    log: (message, error) => console.error(message, error),
  });

  setUploadHoldSource({
    isUploading: (workspaceId, id, assetId) => service.isUploading(workspaceId, id, assetId),
    cancelUpload: (workspaceId, id, assetId) =>
      service.cancelUploadForAsset(workspaceId, id, assetId),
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
  ipcMain.handle(
    IPC_CHANNELS.transfersEnqueueDownload,
    scopedAdmitted("library", (assetId: unknown) =>
      service.enqueueDownload({ workspaceId: activeWorkspace().id, assetId }),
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
