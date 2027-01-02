import { isLoopbackHttpOrigin } from "./access";
import { opsApiSecret } from "./ops-secret";

export type KaipuPlansEnv = { KAIPU_API_URL?: string; OPS_API_SECRET?: string };

export type KaipuSubscription = {
  plan: string;
  status: "active" | "canceled" | "past_due";
  provider: string;
  currentPeriodEnd: number | null;
  inForce: boolean;
  updatedAt: number;
};
export type KaipuStorage = { usedBytes: number; capacityBytes: number | null };
export type KaipuPerson = {
  id: string;
  email: string;
  name: string;
  subscription: KaipuSubscription | null;
  storage: KaipuStorage;
};
export type KaipuPlanGrantResult =
  | "granted"
  | "renewed"
  | "open_ended"
  | "changed"
  | "provider_owned"
  | "not_found";
export type KaipuPlanRevokeResult = "revoked" | "changed" | "provider_owned" | "not_found";
export type KaipuPlanEvent = {
  id: string;
  kind: "granted" | "renewed" | "revoked";
  source: string;
  plan: string;
  months: number | null;
  periodStart: number | null;
  periodEnd: number | null;
  note: string | null;
  createdAt: number;
};
export type KaipuPlanHistory = { person: KaipuPerson | null; events: KaipuPlanEvent[] };
export type KaipuGrantPlanInput = {
  id: string;
  months: number | null;
  note?: string;
  expectedUpdatedAt: number | null;
};
export type KaipuRevokePlanInput = { id: string; expectedUpdatedAt: number };

/** The API's `/ops/v1/*` routes (apps/cloud/convex/lib/opsRoutes.ts). */
export type KaipuPlans = {
  grantPlan(args: KaipuGrantPlanInput): Promise<KaipuPlanGrantResult>;
  revokePlan(args: KaipuRevokePlanInput): Promise<KaipuPlanRevokeResult>;
  planHistory(id: string): Promise<KaipuPlanHistory>;
};

/** Route and status only: never a secret, an address or an upstream body. */
export class KaipuApiError extends Error {
  constructor(
    readonly route: string,
    readonly status: number,
  ) {
    super(`${route} failed (${status})`);
    this.name = "KaipuApiError";
  }
}

const TIMEOUT_MS = 5_000;

function field(value: unknown, key: string): unknown {
  return (value as Record<string, unknown> | null)?.[key];
}

function toText(value: unknown): string {
  if (typeof value !== "string") throw new TypeError("not text");
  return value;
}

function toNumber(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new TypeError("not a number");
  return value;
}

function toBoolean(value: unknown): boolean {
  if (typeof value !== "boolean") throw new TypeError("not a boolean");
  return value;
}

function toList(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new TypeError("not a list");
  return value;
}

function toObject(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError("not an object");
  }
  return value as Record<string, unknown>;
}

function toNullableNumber(value: unknown): number | null {
  return value === null ? null : toNumber(value);
}

function toNullableText(value: unknown): string | null {
  return value === null ? null : toText(value);
}

const SUBSCRIPTION_STATUSES = new Set(["active", "canceled", "past_due"]);
const PLAN_EVENT_KINDS = new Set(["granted", "renewed", "revoked"]);
const GRANT_RESULTS = new Set([
  "granted",
  "renewed",
  "open_ended",
  "changed",
  "provider_owned",
  "not_found",
]);
const REVOKE_RESULTS = new Set(["revoked", "changed", "provider_owned", "not_found"]);

/** Unknown provider or source names still parse: see features/ops-panel.md. */
function toSource(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 64) {
    throw new TypeError("not a source");
  }
  return value;
}

function toSubscription(value: unknown): KaipuSubscription | null {
  if (value === null) return null;
  const row = toObject(value);
  const status = toText(field(row, "status"));
  if (!SUBSCRIPTION_STATUSES.has(status)) throw new TypeError("not a subscription status");
  const plan = toText(field(row, "plan"));
  if (plan.length === 0 || plan.length > 64) throw new TypeError("not a plan");
  return {
    plan,
    status: status as KaipuSubscription["status"],
    provider: toSource(field(row, "provider")),
    currentPeriodEnd: toNullableNumber(field(row, "currentPeriodEnd")),
    inForce: toBoolean(field(row, "inForce")),
    updatedAt: toNumber(field(row, "updatedAt")),
  };
}

function toStorage(value: unknown): KaipuStorage {
  const row = toObject(value);
  return {
    usedBytes: toNumber(field(row, "usedBytes")),
    capacityBytes: toNullableNumber(field(row, "capacityBytes")),
  };
}

function toPerson(value: unknown): KaipuPerson {
  const row = toObject(value);
  return {
    id: toText(field(row, "id")),
    email: toText(field(row, "email")),
    name: toText(field(row, "name")),
    subscription: toSubscription(field(row, "subscription")),
    storage: toStorage(field(row, "storage")),
  };
}

function toPlanEvent(value: unknown): KaipuPlanEvent {
  const row = toObject(value);
  const kind = toText(field(row, "kind"));
  if (!PLAN_EVENT_KINDS.has(kind)) throw new TypeError("not an event kind");
  return {
    id: toText(field(row, "id")),
    kind: kind as KaipuPlanEvent["kind"],
    source: toSource(field(row, "source")),
    plan: toText(field(row, "plan")),
    months: toNullableNumber(field(row, "months")),
    periodStart: toNullableNumber(field(row, "periodStart")),
    periodEnd: toNullableNumber(field(row, "periodEnd")),
    note: toNullableText(field(row, "note")),
    createdAt: toNumber(field(row, "createdAt")),
  };
}

function toPlanHistory(body: unknown): KaipuPlanHistory {
  const row = toObject(body);
  const person = field(row, "person");
  return {
    person: person === null ? null : toPerson(person),
    events: toList(field(row, "events")).map(toPlanEvent),
  };
}

function toGrantResult(value: unknown): KaipuPlanGrantResult {
  const result = field(value, "result");
  if (typeof result !== "string" || !GRANT_RESULTS.has(result)) {
    throw new TypeError("not a grant result");
  }
  return result as KaipuPlanGrantResult;
}

function toRevokeResult(value: unknown): KaipuPlanRevokeResult {
  const result = field(value, "result");
  if (typeof result !== "string" || !REVOKE_RESULTS.has(result)) {
    throw new TypeError("not a revoke result");
  }
  return result as KaipuPlanRevokeResult;
}

/**
 * The origin of a bare `https` one, or of a loopback `http` one. A path, query, fragment or user
 * would change where the secret goes, so null.
 */
export function bareOrigin(address: string): string | null {
  if (!URL.canParse(address)) return null;
  const url = new URL(address);
  if (url.protocol !== "https:" && !isLoopbackHttpOrigin(address)) return null;
  // Compared as a whole: a bare `?` or `#` leaves `search` and `hash` empty.
  return url.href === `${url.origin}/` ? url.origin : null;
}

/** Asks the API over HTTPS, or `undefined` when the link is not set up. */
export function kaipuPlansClient(env: KaipuPlansEnv): KaipuPlans | undefined {
  const address = env.KAIPU_API_URL?.trim();
  const secret = opsApiSecret(env);
  if (!address || !secret) return undefined;
  const origin = bareOrigin(address);
  if (!origin) {
    console.error("ops: KAIPU_API_URL must be a bare https origin, so no plan can be read");
    return undefined;
  }

  async function ask<T>(route: string, body: object, parse: (value: unknown) => T): Promise<T> {
    let response: Response;
    try {
      response = await fetch(`${origin}/ops/v1/${route}`, {
        method: "POST",
        headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
        body: JSON.stringify(body),
        // The secret goes to this address and no other one.
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (error) {
      console.error(`ops: ${route} failed`, error instanceof Error ? error.name : "error");
      throw new KaipuApiError(route, 0);
    }
    if (!response.ok) {
      console.error(`ops: ${route} answered ${response.status}`);
      throw new KaipuApiError(route, response.status);
    }
    try {
      return parse(await response.json());
    } catch (error) {
      console.error(
        `ops: ${route} answered malformed`,
        error instanceof Error ? error.name : "error",
      );
      throw new KaipuApiError(route, response.status);
    }
  }

  return {
    grantPlan: ({ id, months, note, expectedUpdatedAt }) => {
      const payload: Record<string, unknown> = { id, months, expectedUpdatedAt };
      if (note !== undefined) payload.note = note;
      return ask("people.grantPlan", payload, toGrantResult);
    },
    revokePlan: ({ id, expectedUpdatedAt }) =>
      ask("people.revokePlan", { id, expectedUpdatedAt }, toRevokeResult),
    planHistory: (id) => ask("people.planHistory", { id }, toPlanHistory),
  };
}
