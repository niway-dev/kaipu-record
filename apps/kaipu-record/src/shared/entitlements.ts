import type { PlanId } from "@kaipu/domain/constants";
import type { AuthStatus } from "./types/auth";

/**
 * What the account is allowed to do, as the API reports it from
 * `GET /api/v1/me/entitlements`. Mirrors `entitlementsSchema` in `@kaipu/domain`
 * on the wire (dates arrive as ISO strings), once the server emits the cloud
 * fields; auth-client defaults a missing feature flag to false and rejects an
 * answer without `cloudStorageBytes`. Pure type + rules — safe for main and
 * renderer.
 *
 * `plan` is a name for display. Permissions are read from `features`, never by
 * comparing `plan` — that is what keeps a future tier or metered feature from
 * touching every call site.
 */
export interface Entitlements {
  plan: PlanId;
  status: "active" | "canceled" | "past_due";
  /** ISO timestamp, or null when the grant does not lapse on its own. */
  currentPeriodEnd: string | null;
  features: {
    /**
     * Legacy: the desktop no longer gates anything on it — the free app ships
     * without a watermark (backlog/free-tier-no-watermark). Still on the wire
     * until the server drops it.
     */
    watermarkRemoval: boolean;
    /** Whether the account can upload recordings to cloud storage. */
    cloudUploads: boolean;
    /** The account's cloud storage quota, in bytes. `null` means the server has no cap. */
    cloudStorageBytes: number | null;
  };
}

/**
 * What `GET /api/v1/me/entitlements` answers: the entitlements plus who the answer is for and
 * whether that account may use Admin mode (features/admin-mode). Both extras are optional on the
 * wire: an older server sends neither, and main reads that as "not admin". Main splits them off
 * before the plan reaches a renderer, so `Entitlements` itself never carries them. Literal fields
 * on purpose (preload rule); `admin-mode.test.ts` pins them to `meEntitlementsSchema` in the
 * domain.
 */
export interface EntitlementsAnswer extends Entitlements {
  userId?: string;
  admin?: boolean;
}

/**
 * The account before anyone paid — and what an unreachable server falls back to on first run.
 * `cloudStorageBytes` is a LITERAL copy of `PLANS.free.cloudStorageBytes` (250 MB): this file is
 * reachable from the preload bundle, which cannot take value imports from workspace packages
 * (CLAUDE.md). entitlements.test.ts pins it to the domain plan table.
 */
export const FREE_ENTITLEMENTS: Entitlements = {
  plan: "free",
  status: "active",
  currentPeriodEnd: null,
  features: { watermarkRemoval: false, cloudUploads: false, cloudStorageBytes: 250_000_000 },
};

/** The entitlements a status carries, if any: signed-in always, `unknown` when cached, signed-out never. */
export function entitlementsFromStatus(status: AuthStatus): Entitlements | null {
  if (status.kind === "signed-out") return null;
  return status.entitlements ?? null;
}
