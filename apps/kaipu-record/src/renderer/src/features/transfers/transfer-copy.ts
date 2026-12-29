import { formatBytesDecimal } from "@kaipu/domain/constants";
import type { Messages, Translator } from "@kaipu/i18n";
import type {
  EnqueueDownloadReason,
  EnqueueUploadReason,
  TransferCommandReason,
  TransferErrorKind,
  TransferView,
} from "@shared/types/cloud-transfers";
import type { TransferState } from "@shared/types/library-item";

export type TransfersMessageKey = keyof Messages["transfers"];
export type TransferStateWithoutIdle = Exclude<TransferState, "idle">;

const STATE_KEYS: Record<TransferStateWithoutIdle, TransfersMessageKey> = {
  queued: "stateQueuedUpload",
  preparing: "statePreparing",
  uploading: "stateUploading",
  verifying: "stateVerifying",
  downloading: "stateDownloading",
  "paused-offline": "statePausedOffline",
  "paused-auth": "statePausedAuth",
  interrupted: "stateInterrupted",
  cancelling: "stateCancelling",
  failed: "stateFailedUpload",
  deleting: "stateDeleting",
};

/** State copy; queued and failed read by direction. */
export function transferStateKey(
  state: TransferStateWithoutIdle,
  direction: TransferView["direction"],
): TransfersMessageKey {
  if (state === "queued")
    return direction === "upload" ? "stateQueuedUpload" : "stateQueuedDownload";
  if (state === "failed")
    return direction === "upload" ? "stateFailedUpload" : "stateFailedDownload";
  return STATE_KEYS[state];
}

const ERROR_KEYS: Record<TransferErrorKind, TransfersMessageKey> = {
  "quota-exceeded": "errorQuotaExceededUnknown",
  "uploads-paused": "errorUploadsPaused",
  "not-available": "errorNotAvailable",
  conflict: "errorConflict",
  "intent-expired": "errorIntentExpired",
  network: "errorNetwork",
  "file-too-large": "errorFileTooLarge",
  "invalid-size": "errorInvalidSize",
  "unsupported-type": "errorUnsupportedType",
  "too-many-pending": "errorTooManyPending",
  gif: "errorGif",
  "metadata-issue": "errorMetadataIssue",
  evicted: "errorEvicted",
  "still-copying": "errorStillCopying",
  "file-missing": "errorFileMissing",
  "workspace-unavailable": "errorWorkspaceUnavailable",
  "vault-unavailable": "errorVaultUnavailable",
  "disk-full": "errorDiskFull",
  integrity: "errorIntegrity",
  "local-only": "errorLocalOnly",
  unknown: "errorUnknown",
};

export function transferErrorKey(error: TransferErrorKind | null): TransfersMessageKey {
  return error === null ? "errorUnknown" : ERROR_KEYS[error];
}

/** The copy for a failed transfer; other states read their state line. */
export function transferFailedCopy(
  t: Translator<"transfers">,
  transfer: Pick<TransferView, "error" | "missingBytes">,
): string {
  if (transfer.error === "quota-exceeded") {
    return transfer.missingBytes !== null
      ? t("errorQuotaExceeded", { missing: formatBytesDecimal(transfer.missingBytes) })
      : t("errorQuotaExceededUnknown");
  }
  return t(transferErrorKey(transfer.error));
}

export function progressPercent(progress: TransferView["progress"]): number | null {
  if (!progress || progress.totalBytes <= 0) return null;
  return Math.min(100, Math.max(0, Math.round((progress.sentBytes / progress.totalBytes) * 100)));
}

/** A card/row only carries the state and (while running) progress. */
export interface TransferLineInput {
  state: TransferState;
  direction?: TransferView["direction"];
  progress?: TransferView["progress"] | null;
  error?: TransferView["error"];
  missingBytes?: TransferView["missingBytes"];
}

/** The short line under a card/row's location label, or null when nothing is active. */
export function transferLine(
  t: Translator<"transfers">,
  transfer: TransferLineInput,
): string | null {
  if (transfer.state === "idle") return null;
  const direction =
    transfer.direction ?? (transfer.state === "downloading" ? "download" : "upload");
  if (transfer.state === "failed") {
    return transfer.error
      ? transferFailedCopy(t, {
          error: transfer.error,
          missingBytes: transfer.missingBytes ?? null,
        })
      : t(direction === "upload" ? "stateFailedUpload" : "stateFailedDownload");
  }
  if (transfer.state === "uploading" || transfer.state === "downloading") {
    const percent = progressPercent(transfer.progress ?? null);
    if (percent !== null) {
      return t(
        transfer.state === "uploading" ? "transferLineUploading" : "transferLineDownloading",
        { percent },
      );
    }
  }
  if (transfer.state === "queued") {
    return t(direction === "upload" ? "transferLineQueued" : "stateQueuedDownload");
  }
  return t(transferStateKey(transfer.state, direction));
}

const ENQUEUE_UPLOAD_REASONS: Record<EnqueueUploadReason, TransfersMessageKey> = {
  "flag-off": "reasonFlagOff",
  "signed-out": "reasonSignedOut",
  "invalid-id": "reasonInvalidId",
  "not-found": "reasonNotFound",
  "asset-mismatch": "reasonNotFound",
  gif: "reasonGif",
  "metadata-issue": "reasonMetadataIssue",
  evicted: "reasonEvicted",
  "still-copying": "reasonStillCopying",
  "local-only": "reasonLocalOnly",
  "already-uploading": "reasonAlreadyUploading",
  "already-in-cloud": "reasonAlreadyInCloud",
  "workspace-unavailable": "reasonWorkspaceUnavailable",
  "store-unavailable": "reasonStoreUnavailable",
  unknown: "reasonNotAllowed",
};

const ENQUEUE_DOWNLOAD_REASONS: Record<EnqueueDownloadReason, TransfersMessageKey> = {
  "flag-off": "reasonFlagOff",
  "signed-out": "reasonSignedOut",
  "invalid-id": "reasonInvalidId",
  "not-in-cloud": "reasonNotInCloud",
  "in-trash": "reasonInTrash",
  "already-local": "reasonAlreadyLocal",
  "already-downloading": "reasonAlreadyDownloading",
  "workspace-unavailable": "reasonWorkspaceUnavailable",
  "store-unavailable": "reasonStoreUnavailable",
  unknown: "reasonNotAllowed",
};

const COMMAND_REASONS: Record<TransferCommandReason, TransfersMessageKey> = {
  "flag-off": "reasonFlagOff",
  "signed-out": "reasonSignedOut",
  "invalid-id": "reasonInvalidId",
  "not-found": "reasonNotFound",
  "not-cancellable": "reasonNotCancellable",
  "not-retryable": "reasonNotRetryable",
  unknown: "reasonNotAllowed",
};

export function enqueueUploadReasonKey(reason: EnqueueUploadReason): TransfersMessageKey {
  return ENQUEUE_UPLOAD_REASONS[reason];
}

export function enqueueDownloadReasonKey(reason: EnqueueDownloadReason): TransfersMessageKey {
  return ENQUEUE_DOWNLOAD_REASONS[reason];
}

export function commandReasonKey(reason: TransferCommandReason): TransfersMessageKey {
  return COMMAND_REASONS[reason];
}
