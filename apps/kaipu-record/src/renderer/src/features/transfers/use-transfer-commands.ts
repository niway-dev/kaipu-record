import { useMemo } from "react";
import { useTranslations } from "@kaipu/i18n";
import type {
  EnqueueDownloadResult,
  EnqueueUploadResult,
  TransferCommandResult,
} from "@shared/types/cloud-transfers";
import { showToast } from "@renderer/ui/toast-store";
import {
  commandReasonKey,
  enqueueDownloadReasonKey,
  enqueueUploadReasonKey,
} from "./transfer-copy";

export interface TransferCommands {
  upload(localId: string, assetId: string): Promise<EnqueueUploadResult>;
  download(assetId: string): Promise<EnqueueDownloadResult>;
  cancel(transferId: string): Promise<TransferCommandResult>;
  retry(transferId: string): Promise<TransferCommandResult>;
  retryAllPending(): Promise<TransferCommandResult>;
  clearFinished(): Promise<TransferCommandResult>;
  switchManual(workspaceId: string | null): Promise<boolean>;
}

/** Turns command failures into one toast with the matching copy; never throws. */
export function useTransferCommands(): TransferCommands {
  const t = useTranslations("transfers");
  return useMemo(() => {
    const command = async (
      run: () => Promise<TransferCommandResult>,
    ): Promise<TransferCommandResult> => {
      try {
        const result = await run();
        if (!result.ok) showToast({ message: t(commandReasonKey(result.reason)) });
        return result;
      } catch {
        showToast({ message: t("reasonNotAllowed") });
        return { ok: false, reason: "unknown" };
      }
    };
    return {
      async upload(localId, assetId) {
        try {
          const result = await window.electronAPI.enqueueUpload(localId, assetId);
          if (!result.ok) showToast({ message: t(enqueueUploadReasonKey(result.reason)) });
          return result;
        } catch {
          showToast({ message: t("reasonNotAllowed") });
          return { ok: false, reason: "unknown" };
        }
      },
      async download(assetId) {
        try {
          const result = await window.electronAPI.enqueueDownload(assetId);
          if (!result.ok) showToast({ message: t(enqueueDownloadReasonKey(result.reason)) });
          return result;
        } catch {
          showToast({ message: t("reasonNotAllowed") });
          return { ok: false, reason: "unknown" };
        }
      },
      cancel: (transferId) => command(() => window.electronAPI.cancelTransfer(transferId)),
      retry: (transferId) => command(() => window.electronAPI.retryTransfer(transferId)),
      retryAllPending: () => command(() => window.electronAPI.retryAllPendingTransfers()),
      clearFinished: () => command(() => window.electronAPI.clearFinishedTransfers()),
      async switchManual(workspaceId) {
        try {
          if (workspaceId) {
            const result = await window.electronAPI.settingsScope.setOverride(
              workspaceId,
              "uploadMode",
              "manual",
            );
            if (result.ok) return true;
          } else {
            await window.electronAPI.updateSettings({ uploadMode: "manual" });
            return true;
          }
          showToast({ message: t("switchManualFailed") });
          return false;
        } catch {
          showToast({ message: t("switchManualFailed") });
          return false;
        }
      },
    };
  }, [t]);
}
