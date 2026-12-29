// Rationale and contracts: features/cloud-transfers.md
import type { CapacityView } from "@kaipu/domain/capacity";
import type { AuthStatus } from "./types/auth";
import type { StorageUsage } from "./types/cloud-storage";
import type { UploadMode } from "./types/ipc";
import type { TransferState } from "./types/library-item";

/** Mirrors @kaipu/domain/constants (preload cannot load workspace TS at runtime). */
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
  /** `null` while the first auth status has not landed. */
  auth: AuthStatus | null;
  /** Effective upload mode of the active workspace; `null` while settings load. */
  uploadMode: UploadMode | null;
  capacity: CapacityView;
}

/** One answer for the Library, the transfer panel and Sweep (step 8 consumes it as is). */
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
      if (!capacity.usage.uploadsEnabled) return "uploads-paused";
      if (uploadMode === null) return "unknown";
      if (uploadMode === "local-only") return "local-only";
      // Automatic is not offered yet; a device that saved it behaves as Manual.
      return "ready";
  }
}

export type UploadFit =
  | { kind: "fits" }
  | { kind: "too-big" }
  | { kind: "over-quota"; missingBytes: number }
  | { kind: "unknown" };

export interface UploadFitItem {
  kind: "recording" | "screenshot";
  fileSizeBytes: number;
}

/** Per-file cap and account quota, with the same missing-bytes math as the server. */
export function uploadFit(item: UploadFitItem, usage: StorageUsage | null): UploadFit {
  if (!Number.isFinite(item.fileSizeBytes) || item.fileSizeBytes <= 0) return { kind: "unknown" };
  const cap = item.kind === "screenshot" ? CLOUD_MAX_SCREENSHOT_BYTES : CLOUD_MAX_VIDEO_BYTES;
  if (item.fileSizeBytes > cap) return { kind: "too-big" };
  if (
    usage === null ||
    usage.capacityBytes <= 0 ||
    !Number.isFinite(usage.usedBytes) ||
    !Number.isFinite(usage.reservedBytes)
  ) {
    return { kind: "unknown" };
  }
  const missingBytes =
    usage.usedBytes + usage.reservedBytes + item.fileSizeBytes - usage.capacityBytes;
  if (missingBytes > 0) return { kind: "over-quota", missingBytes };
  return { kind: "fits" };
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

/** Controls per the states table (design/cloud-03-manual-transfers.md). */
export function isTransferCancellable(state: TransferState): boolean {
  return CANCELLABLE.has(state);
}

export function isTransferRetryable(state: TransferState): boolean {
  return RETRYABLE.has(state);
}

/** States counted on the Library header badge: everything still listed (active plus failed). */
export function isTransferBadgeState(state: Exclude<TransferState, "idle">): boolean {
  return state !== "deleting";
}
