import type { CloudReadiness, UploadFit, UploadFitItem } from "@shared/cloud-transfers-selectors";
import type { StorageUsage } from "@shared/types/cloud-storage";
import type { SweepAppliedItem } from "@shared/types/library-sweep";
import { sweepUploadFit, type SweepDirection, type SweepItem } from "@shared/sweep-session";

const DAY_MS = 24 * 60 * 60 * 1000;

/** How long a dismissed or shown Sweep nudge stays quiet. */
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

/** What pressing ↑ on the current card means, by the account's Cloud readiness. */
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
  if (
    readiness === "local-only" ||
    readiness === "signed-out" ||
    readiness === "email-unverified"
  ) {
    return { kind: "sheet", mode: readiness };
  }
  // ready
  if (item.kind === "gif") return { kind: "favourite-only" };
  const fit = sweepUploadFit(
    { kind: item.kind, fileSizeBytes: item.sizeBytes },
    usage,
    plannedUploads,
  );
  switch (fit.kind) {
    case "fits":
      return { kind: "cloud" };
    case "too-big":
      return { kind: "refused", fit };
    case "over-quota":
      return { kind: "refused", fit };
    case "unknown":
      return { kind: "favourite-only" };
  }
}

export function isFavouriteOnlyStamp(offer: SweepCloudOffer): boolean {
  return offer.kind === "favourite-only";
}

/** Space left in the account after every upload already planned in this session. */
export function sweepCloudRemainingBytes(
  usage: StorageUsage | null,
  plannedBytes: number,
): number | null {
  if (!usage) return null;
  const values = [usage.capacityBytes, usage.usedBytes, usage.reservedBytes];
  if (!values.every((value) => Number.isFinite(value))) return null;
  if (usage.capacityBytes <= 0 || usage.usedBytes < 0 || usage.reservedBytes < 0) return null;
  const planned = Number.isFinite(plannedBytes) && plannedBytes > 0 ? plannedBytes : 0;
  return Math.max(0, usage.capacityBytes - usage.usedBytes - usage.reservedBytes - planned);
}

export function sweepAgeDays(createdAt: number, now: number): number {
  if (!Number.isFinite(createdAt) || !Number.isFinite(now)) return 0;
  return Math.max(0, Math.floor((now - createdAt) / DAY_MS));
}

/** Less than 12 px in both axes is the dead zone; otherwise the dominant axis decides. */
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

/** The toast counts exactly what main applied, not what the session wished for. */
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
