import type { CapacityView } from "@kaipu/domain/capacity";
import type { AuthStatus } from "./types/auth";
import type { StorageUsage } from "./types/cloud-storage";
import type { UploadMode } from "./types/ipc";
import type { TransferState } from "./types/library-item";

export const CLOUD_MAX_VIDEO_BYTES = 1_000_000_000;
export const CLOUD_MAX_SCREENSHOT_BYTES = 25_000_000;

export type CloudReadiness =
  | "ready"
  | "flag-off"
  | "signed-out"
  | "email-unverified"
  | "local-only"
  | "uploads-paused"
  | "not-available"
  | "unknown";

export interface CloudReadinessInput {
  flagOn: boolean;
  auth: AuthStatus | null;
  uploadMode: UploadMode | null;
  capacity: CapacityView;
}

export function cloudReadiness({
  flagOn,
  auth,
  uploadMode,
  capacity,
}: CloudReadinessInput): CloudReadiness {
  if (!flagOn) return "flag-off";
  if (auth === null) return "unknown";
  if (auth.kind === "signed-out") return "signed-out";
  if (auth.kind === "unknown") return "unknown";
  switch (capacity.kind) {
    case "signed-out":
    case "session-expired":
      return "signed-out";
    case "beta-unavailable":
      return "email-unverified";
    case "not-available":
      return "not-available";
    case "loading":
    case "error":
      return "unknown";
    case "usage":
      if (!capacity.usage.cloudUploads) return "email-unverified";
      if (!capacity.usage.uploadsEnabled) return "uploads-paused";
      if (uploadMode === null) return "unknown";
      if (uploadMode === "local-only") return "local-only";
      return "ready";
  }
}

export type UploadFit =
  | { kind: "fits" }
  | { kind: "too-big" }
  | { kind: "over-quota"; missingBytes: number }
  | { kind: "unknown" };

// A copy of `fitsIn` in `@kaipu/domain/capacity`: `src/shared` takes no value import from a
// workspace package (the preload cannot load it). The test pins the two together.
export function fitsIn(needed: number, available: number | null): boolean {
  return available === null || needed <= available;
}

export interface UploadFitItem {
  kind: "recording" | "screenshot";
  fileSizeBytes: number;
}

export function uploadFit(item: UploadFitItem, usage: StorageUsage | null): UploadFit {
  if (!Number.isFinite(item.fileSizeBytes) || item.fileSizeBytes <= 0) return { kind: "unknown" };
  const cap = item.kind === "screenshot" ? CLOUD_MAX_SCREENSHOT_BYTES : CLOUD_MAX_VIDEO_BYTES;
  if (item.fileSizeBytes > cap) return { kind: "too-big" };
  if (usage === null) return { kind: "unknown" };
  const { capacityBytes, usedBytes, reservedBytes, availableBytes } = usage;
  const isByteCount = (value: number): boolean => Number.isFinite(value) && value >= 0;
  if (!isByteCount(usedBytes) || !isByteCount(reservedBytes)) return { kind: "unknown" };
  if (capacityBytes === null || availableBytes === null) {
    return capacityBytes === availableBytes ? { kind: "fits" } : { kind: "unknown" };
  }
  if (!isByteCount(capacityBytes) || !isByteCount(availableBytes)) return { kind: "unknown" };
  const free = capacityBytes - usedBytes - reservedBytes;
  if (fitsIn(item.fileSizeBytes, free)) return { kind: "fits" };
  return { kind: "over-quota", missingBytes: item.fileSizeBytes - free };
}

const CANCELLABLE: ReadonlySet<TransferState> = new Set([
  "queued",
  "preparing",
  "uploading",
  "downloading",
  "paused-offline",
  "interrupted",
  "failed",
]);

const RETRYABLE: ReadonlySet<TransferState> = new Set(["interrupted", "failed"]);

export function isTransferCancellable(state: TransferState): boolean {
  return CANCELLABLE.has(state);
}

export function isTransferRetryable(state: TransferState): boolean {
  return RETRYABLE.has(state);
}

export function isTransferBadgeState(state: Exclude<TransferState, "idle">): boolean {
  return state !== "deleting";
}
