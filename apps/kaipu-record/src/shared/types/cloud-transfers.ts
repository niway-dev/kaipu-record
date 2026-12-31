// Rationale and contracts: features/cloud-transfers.md
import type { TransferState } from "./library-item";

export const TRANSFER_DIRECTIONS = ["upload", "download"] as const;
export type TransferDirection = (typeof TRANSFER_DIRECTIONS)[number];

export const TRANSFER_ERRORS = [
  "quota-exceeded",
  "uploads-paused",
  "not-available",
  "conflict",
  "intent-expired",
  "network",
  "file-too-large",
  "invalid-size",
  "unsupported-type",
  "too-many-pending",
  "gif",
  "metadata-issue",
  "evicted",
  "still-copying",
  "file-missing",
  "workspace-unavailable",
  "vault-unavailable",
  "disk-full",
  "integrity",
  "local-only",
  "unknown",
] as const;
export type TransferErrorKind = (typeof TRANSFER_ERRORS)[number];

export interface TransferView {
  transferId: string;
  direction: TransferDirection;
  assetId: string;
  localId: string | null;
  workspaceId: string;
  state: Exclude<TransferState, "idle">;
  progress: { sentBytes: number; totalBytes: number } | null;
  error: TransferErrorKind | null;
  missingBytes: number | null;
  attempts: number;
  createdAt: number;
  updatedAt: number;
}

export type EnqueueUploadReason =
  | "flag-off"
  | "signed-out"
  | "invalid-id"
  | "not-found"
  | "asset-mismatch"
  | "gif"
  | "metadata-issue"
  | "evicted"
  | "still-copying"
  | "local-only"
  | "already-uploading"
  | "already-in-cloud"
  | "workspace-unavailable"
  | "store-unavailable"
  | "unknown";

export type EnqueueUploadResult =
  | { ok: true; transferId: string }
  | { ok: false; reason: EnqueueUploadReason };

export type EnqueueDownloadReason =
  | "flag-off"
  | "signed-out"
  | "invalid-id"
  | "not-in-cloud"
  | "in-trash"
  | "already-local"
  | "already-downloading"
  | "workspace-unavailable"
  | "store-unavailable"
  | "unknown";

export type EnqueueDownloadResult =
  | { ok: true; transferId: string }
  | { ok: false; reason: EnqueueDownloadReason; entryId?: string };

export type TransferCommandReason =
  | "flag-off"
  | "signed-out"
  | "invalid-id"
  | "not-found"
  | "not-cancellable"
  | "not-retryable"
  | "unknown";

export type TransferCommandResult = { ok: true } | { ok: false; reason: TransferCommandReason };

export type TransferListResult =
  | { ok: true; transfers: TransferView[] }
  | { ok: false; reason: "flag-off" };

export function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  );
}
