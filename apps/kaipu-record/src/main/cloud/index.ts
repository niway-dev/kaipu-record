import { ipcMain } from "electron";
import { IPC_CHANNELS } from "@shared/types";
import type { StorageUsageResult } from "@shared/types/cloud-storage";
import type { AuthHandle } from "../infrastructure/auth-store";
import { fetchStorageUsage } from "./storage-client";
import { StorageUsageService } from "./storage-usage-service";

/** Cloud account IPC that is not about the library itself (capacity today). */
export function registerCloudStorageHandlers(deps: { auth: AuthHandle; serverUrl: string }): void {
  const usage = new StorageUsageService({
    account: deps.auth.getCurrentAccount,
    fetchUsage: (token) => fetchStorageUsage({ serverUrl: deps.serverUrl }, token),
  });
  ipcMain.handle(IPC_CHANNELS.getStorageUsage, (): Promise<StorageUsageResult> => usage.get());
}

export {
  registerCloudTransferHandlers,
  type CloudTransferRegistration,
  type CloudTransferRegistrationDeps,
} from "./transfers";
export { CloudTransferService } from "./transfers/transfer-service";
export {
  cloudUploadsEnabled,
  reportCloudUploadsFlag,
  resolveCloudUploadsEnabled,
  setReportedCloudUploads,
} from "./transfers/flag";
