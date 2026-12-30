import type { CloudReadiness, UploadFit, UploadFitItem } from "@shared/cloud-transfers-selectors";
import type { StorageUsage } from "@shared/types/cloud-storage";
import type { SweepAppliedItem } from "@shared/types/library-sweep";
import { sweepUploadFit, type SweepDirection, type SweepItem } from "@shared/sweep-session";

const DAY_MS = 24 * 60 * 60 * 1000;

export const SWEEP_NUDGE_INTERVAL_MS = 30 * DAY_MS;
export const SWEEP_NUDGE_STORAGE_KEY = "kaipu.sweep.nudgeShownAt";

export function isSweepNudgeDue(
  lastShownAt: number | null,
  now: number,
  oldCount: number,
): boolean {
  if (oldCount <= 0) return false;
  if (lastShownAt === null || !Number.isFinite(lastShownAt)) return true;
  if (lastShownAt > now) return false;
  return now - lastShownAt >= SWEEP_NUDGE_INTERVAL_MS;
}

export function readSweepNudgeShownAt(): number | null {
  try {
    const raw = globalThis.localStorage?.getItem(SWEEP_NUDGE_STORAGE_KEY);
    if (!raw) return null;
    const value = Number(raw);
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

export function writeSweepNudgeShownAt(now: number): void {
  try {
    globalThis.localStorage?.setItem(SWEEP_NUDGE_STORAGE_KEY, String(now));
  } catch {
    // Private or full storage: the nudge still hides for this session.
  }
}

export type SweepCloudOffer =
  | { readonly kind: "cloud" }
  | { readonly kind: "favourite-only" }
  | {
      readonly kind: "sheet";
      readonly mode: "local-only" | "signed-out" | "email-unverified";
    }
  | {
      readonly kind: "refused";
      readonly fit: Extract<UploadFit, { kind: "too-big" } | { kind: "over-quota" }>;
    };

export function sweepCloudOffer(
  item: Pick<SweepItem, "kind" | "sizeBytes" | "inCloud">,
  readiness: CloudReadiness,
  usage: StorageUsage | null,
  plannedUploads: readonly UploadFitItem[] = [],
): SweepCloudOffer {
  if (
    readiness === "flag-off" ||
    readiness === "uploads-paused" ||
    readiness === "not-available" ||
    readiness === "unknown"
  ) {
    return { kind: "favourite-only" };
  }
  if (item.inCloud) return { kind: "cloud" };
  if (item.kind === "gif") return { kind: "favourite-only" };
  const fit = sweepUploadFit(
    { kind: item.kind, fileSizeBytes: item.sizeBytes },
    usage,
    plannedUploads,
  );
  if (fit.kind === "too-big" || fit.kind === "over-quota") {
    return { kind: "refused", fit };
  }
  if (
    readiness === "local-only" ||
    readiness === "signed-out" ||
    readiness === "email-unverified"
  ) {
    return { kind: "sheet", mode: readiness };
  }
  if (fit.kind === "fits") return { kind: "cloud" };
  return { kind: "favourite-only" };
}

export function isFavouriteOnlyStamp(offer: SweepCloudOffer): boolean {
  return offer.kind === "favourite-only";
}

const isByteCount = (value: number): boolean => Number.isFinite(value) && value >= 0;

function plannedOrZero(plannedBytes: number): number {
  return Number.isFinite(plannedBytes) && plannedBytes > 0 ? plannedBytes : 0;
}

/** What is left after the planned uploads. `null` when unknown, or when there is no cap. */
export function sweepCloudRemainingBytes(
  usage: StorageUsage | null,
  plannedBytes: number,
): number | null {
  if (!usage) return null;
  const { capacityBytes, usedBytes, reservedBytes } = usage;
  if (capacityBytes === null) return null;
  if (![capacityBytes, usedBytes, reservedBytes].every(isByteCount)) return null;
  return Math.max(0, capacityBytes - usedBytes - reservedBytes - plannedOrZero(plannedBytes));
}

/**
 * For a server with no cap, where there is nothing left to count down: the space used, or what
 * will be used once the planned uploads finish. `null` for a capped or unknown server.
 */
export function sweepCloudUsedBytes(
  usage: StorageUsage | null,
  plannedBytes: number,
): number | null {
  if (!usage || usage.capacityBytes !== null) return null;
  const { usedBytes, reservedBytes } = usage;
  if (![usedBytes, reservedBytes].every(isByteCount)) return null;
  const planned = plannedOrZero(plannedBytes);
  return planned > 0 ? usedBytes + reservedBytes + planned : usedBytes;
}

export function sweepAgeDays(createdAt: number, now: number): number {
  if (!Number.isFinite(createdAt) || !Number.isFinite(now)) return 0;
  return Math.max(0, Math.floor((now - createdAt) / DAY_MS));
}

export function sweepDragDirection(dx: number, dy: number): SweepDirection | null {
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (ax < 12 && ay < 12) return null;
  if (ax >= ay) return dx > 0 ? "right" : "left";
  return dy < 0 ? "up" : "down";
}

export interface SweepToastCounts {
  trash: number;
  deleted: number;
  kept: number;
  uploading: number;
}

export function sweepToastCounts(applied: readonly SweepAppliedItem[]): SweepToastCounts {
  let trash = 0;
  let deleted = 0;
  let kept = 0;
  let uploading = 0;
  for (const item of applied) {
    if (item.action === "trash") trash += 1;
    else if (item.action === "deleteNow") deleted += 1;
    else {
      kept += 1;
      if (item.action === "cloud" && typeof item.transferId === "string") uploading += 1;
    }
  }
  return { trash, deleted, kept, uploading };
}
