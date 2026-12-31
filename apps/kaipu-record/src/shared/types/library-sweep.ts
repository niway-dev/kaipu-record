import type { TrashSkipReason } from "./library-trash";
import type { EnqueueUploadReason } from "./cloud-transfers";

export const SWEEP_KEEP_DAYS = 90;
export const SWEEP_KEEP_MS = SWEEP_KEEP_DAYS * 24 * 60 * 60 * 1000;

export const SWEEP_APPLY_ACTIONS = ["trash", "keep", "cloud", "favoriteOnly", "deleteNow"] as const;
export type SweepApplyAction = (typeof SWEEP_APPLY_ACTIONS)[number];

export interface SweepApplyDecision {
  assetId: string;
  action: SweepApplyAction;
}

export interface SweepAppliedItem {
  assetId: string;
  action: SweepApplyAction;
  entryId?: string;
  transferId?: string;
  favoriteOnly?: boolean;
  uploadError?: EnqueueUploadReason;
}

export interface SweepFailedItem {
  assetId: string;
  action: SweepApplyAction;
  reason: TrashSkipReason | "invalid-decision";
}

export interface SweepApplyResult {
  batchId: string;
  applied: SweepAppliedItem[];
  failed: SweepFailedItem[];
}

export type SweepBoundRefusal = "not-found" | "foreign-workspace" | "foreign-account";

export type SweepUndoFailureReason =
  | "not-found"
  | "already-live"
  | "evicted"
  | "failed"
  | "upload-cancel-failed"
  | "cloud-delete-failed"
  | "cloud-origin-unproven";

export interface SweepRestoredItem {
  assetId: string;
  action: SweepApplyAction;
  id?: string;
  entryId?: string;
  renamed?: boolean;
}

export interface SweepUndoFailure {
  assetId: string;
  action: SweepApplyAction;
  reason: SweepUndoFailureReason;
}

export type SweepUndoResult =
  | {
      ok: true;
      batchId: string;
      restored: SweepRestoredItem[];
      failed: SweepUndoFailure[];
    }
  | { ok: false; batchId: string; reason: SweepBoundRefusal };

export type SweepFinalizeResult =
  | { ok: true; purged: string[] }
  | { ok: false; reason: SweepBoundRefusal };

export type SweepBeginResult =
  | { ok: true; finalized: number }
  | { ok: false; reason: "flag-off" | "busy" };

export interface SweepHash {
  assetId: string;
  sha256: string;
}

export type SweepHashResult =
  | { ok: true; hashes: SweepHash[]; cancelled: boolean }
  | { ok: false; reason: "flag-off" | "invalid" };

export interface SweepHashRequest {
  sessionId: string;
  assetIds: readonly string[];
}
