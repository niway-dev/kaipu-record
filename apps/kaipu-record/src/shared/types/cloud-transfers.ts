/**
 * Cloud transfer contracts shared with the preload and the renderer (features/cloud-transfers).
 * Pure types only: no paths, tokens, signed URLs or object keys ever appear here.
 */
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
  "local-only",
  "unknown",
] as const;
export type TransferErrorKind = (typeof TRANSFER_ERRORS)[number];

/** A transfer as the renderer and `LibraryItem.transfer` see it. */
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

/** What `transfers:enqueue-upload` accepted or why it refused. */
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
  | "unknown";

export type EnqueueUploadResult =
  | { ok: true; transferId: string }
  | { ok: false; reason: EnqueueUploadReason };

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

/** UUID shape used to validate renderer-supplied ids in main. */
export function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  );
}
