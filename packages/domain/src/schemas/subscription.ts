import { z } from "zod";

import { PLAN_IDS, PLANS } from "../constants/plans";

/**
 * Commercial state, kept apart from identity on purpose: Better Auth owns `user`
 * and `session`; this module owns what the user has paid for. Nothing here is
 * read by the auth layer, and the auth layer is never read by this.
 */

/** The plan is a *name* (shown in Settings). Permissions come from `features`, never from this. */
export const planSchema = z.enum(PLAN_IDS);
export type Plan = z.infer<typeof planSchema>;

export const subscriptionStatusSchema = z.enum(["active", "canceled", "past_due"]);
export type SubscriptionStatus = z.infer<typeof subscriptionStatusSchema>;

/**
 * Who wrote the row. `manual` is a first-class value — an operator granting a
 * plan by hand (comps, testing) — so it coexists with rows a billing provider
 * later syncs, rather than being a hack that gets overwritten.
 */
export const subscriptionProviderSchema = z.enum(["manual", "stripe", "autumn"]);
export type SubscriptionProvider = z.infer<typeof subscriptionProviderSchema>;

export const subscriptionBaseSchema = z.object({
  id: z.string(),
  userId: z.string(),
  plan: planSchema,
  status: subscriptionStatusSchema,
  /** `null` = does not expire (manual grants). A provider fills this and the grant lapses on its own. */
  currentPeriodEnd: z.date().nullable(),
  provider: subscriptionProviderSchema,
  /** The provider's own id (`sub_…`), when there is one. */
  providerRef: z.string().nullable(),
  createdAt: z.date(),
  updatedAt: z.date(),
});
export type SubscriptionBase = z.infer<typeof subscriptionBaseSchema>;

/**
 * What a client is allowed to do — derived, never stored. `features` is a map so
 * a future metered feature (a balance) is an added key, not a redesign.
 */
export const entitlementsSchema = z.object({
  plan: planSchema,
  status: subscriptionStatusSchema,
  currentPeriodEnd: z.date().nullable(),
  features: z.object({
    watermarkRemoval: z.boolean(),
    /** May this account create upload intents: true once its email is verified (Task 0 #8). */
    cloudUploads: z.boolean(),
    /**
     * Total cloud capacity in decimal bytes; `null` is a server with no cap, never a large number.
     * Compare through `fitsIn` from `@kaipu/domain/capacity`. Read/delete never depends on it.
     */
    cloudStorageBytes: z.number().int().nonnegative().nullable(),
  }),
});
export type Entitlements = z.infer<typeof entitlementsSchema>;

// --- Pure rules (no I/O) ---------------------------------------------------

export const FREE_ENTITLEMENTS: Entitlements = {
  plan: "free",
  status: "active",
  currentPeriodEnd: null,
  features: {
    watermarkRemoval: false,
    cloudUploads: false,
    cloudStorageBytes: PLANS.free.cloudStorageBytes,
  },
};

/** A subscription grants its features only while active and inside its period. */
export function isSubscriptionInForce(sub: SubscriptionBase, now: Date): boolean {
  if (sub.status !== "active") return false;
  if (sub.currentPeriodEnd && sub.currentPeriodEnd.getTime() <= now.getTime()) return false;
  return true;
}

const MAX_MANUAL_MONTHS = 36;

/** Invalid input to `manualGrantPeriod`: months must be a whole number from 1 to 36 or null. */
export class ManualGrantPeriodError extends Error {
  constructor(message = "months must be a whole number from 1 to 36, or null") {
    super(message);
    this.name = "ManualGrantPeriodError";
  }
}

export type ManualGrantPeriod =
  | { kind: "open-ended" }
  | { kind: "granted"; start: Date; end: Date | null }
  | { kind: "renewed"; start: Date; end: Date | null };

/** UTC calendar months, clamped to the target month's last day, keeping the time of day. */
function addUtcMonths(date: Date, months: number): Date {
  const total = date.getUTCMonth() + months;
  const year = date.getUTCFullYear() + Math.floor(total / 12);
  const month = ((total % 12) + 12) % 12;
  const lastDay = new Date(0);
  lastDay.setUTCFullYear(year, month + 1, 0);
  const result = new Date(0);
  result.setUTCFullYear(year, month, Math.min(date.getUTCDate(), lastDay.getUTCDate()));
  result.setUTCHours(
    date.getUTCHours(),
    date.getUTCMinutes(),
    date.getUTCSeconds(),
    date.getUTCMilliseconds(),
  );
  return result;
}

/**
 * The decision for a manual grant, pure and without I/O. Extending a plan still in force starts
 * at its current end; anything else starts now. Null months means no end date.
 */
export function manualGrantPeriod(
  current: SubscriptionBase | null,
  plan: Plan,
  months: number | null,
  now: Date,
): ManualGrantPeriod {
  if (months !== null && (!Number.isInteger(months) || months < 1 || months > MAX_MANUAL_MONTHS)) {
    throw new ManualGrantPeriodError();
  }
  const end = (start: Date) => (months === null ? null : addUtcMonths(start, months));
  if (current !== null && current.plan === plan && isSubscriptionInForce(current, now)) {
    if (current.currentPeriodEnd === null) return { kind: "open-ended" };
    if (months === null) return { kind: "renewed", start: now, end: null };
    const start = current.currentPeriodEnd;
    return { kind: "renewed", start, end: end(start) };
  }
  return { kind: "granted", start: now, end: end(now) };
}

/** Which limits a server enforces. The hosted service enforces both; a self-hosted one may not. */
export interface EnforcedLimits {
  /** Off: every account has the paid features, whatever its subscription row says. */
  plans: boolean;
  /** Off: capacity is `null`, no cap. */
  storageQuota: boolean;
}

const EVERY_LIMIT: EnforcedLimits = { plans: true, storageQuota: true };

export interface EntitlementInputs {
  /** Whether the account's email is verified (Task 0 #8), not from billing. */
  cloudAccess: boolean;
  /** Defaults to enforcing everything. */
  limits?: EnforcedLimits;
}

/**
 * The single place the plan → permissions rule lives. No row means free. A row
 * that is not in force keeps reporting its plan name (so the UI can say "your
 * Pro plan lapsed") but grants nothing. Cloud upload access is independent of
 * billing: it follows email verification, passed in via `inputs.cloudAccess`.
 *
 * A server that does not enforce plans reports the paid plan for everyone, so no client offers
 * an upgrade that would change nothing.
 */
export function deriveEntitlements(
  sub: SubscriptionBase | null,
  now: Date,
  inputs: EntitlementInputs = { cloudAccess: false },
): Entitlements {
  const limits = inputs.limits ?? EVERY_LIMIT;
  const row = limits.plans ? sub : null;
  const proInForce = limits.plans
    ? row !== null && row.plan === "pro" && isSubscriptionInForce(row, now)
    : true;
  return {
    plan: limits.plans ? (row?.plan ?? "free") : "pro",
    status: row?.status ?? "active",
    currentPeriodEnd: row?.currentPeriodEnd ?? null,
    features: {
      watermarkRemoval: proInForce,
      cloudUploads: inputs.cloudAccess,
      // Capacity comes from the plan table; it never depends on verification — an unverified
      // account has `cloudUploads: false`, so it gets no cloud whatever its capacity reads.
      cloudStorageBytes: limits.storageQuota
        ? PLANS[proInForce ? "pro" : "free"].cloudStorageBytes
        : null,
    },
  };
}
