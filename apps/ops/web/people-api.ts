import { isValidEmail } from "../shared/email";

export type Invite = { email: string; invitedAt: number };
export type InviteList = { mode: string; signUpUrl: string; invites: Invite[] };
export type InviteResult = "invited" | "already_invited" | "has_account" | "blocked" | "invalid";
export type InviteOutcome = { email: string; result: InviteResult };
export type PlanSubscription = {
  plan: string;
  status: "active" | "canceled" | "past_due";
  provider: string;
  currentPeriodEnd: number | null;
  inForce: boolean;
  updatedAt: number;
};
export type StorageUsage = { usedBytes: number; capacityBytes: number | null };
export type Person = {
  id: string;
  email: string;
  name: string;
  createdAt: number;
  blocked: boolean;
  subscription: PlanSubscription | null;
  storage: StorageUsage;
};
export type PeoplePage = { people: Person[]; nextCursor: string | null };
export type PlanGrantResult =
  | "granted"
  | "renewed"
  | "open_ended"
  | "changed"
  | "provider_owned"
  | "not_found";
export type PlanRevokeResult = "revoked" | "changed" | "provider_owned" | "not_found";
export type PlanResult = PlanGrantResult | PlanRevokeResult;
export type PlanEvent = {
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
export type PlanHistory = { person: Person | null; events: PlanEvent[] };
export type PlanGrantInput = {
  id: string;
  months: number | null;
  note?: string;
  expectedUpdatedAt: number | null;
};

export const MAX_INVITES = 50;

export class OpsApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`ops request failed (${status}${code ? `: ${code}` : ""})`);
    this.name = "OpsApiError";
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function asText(value: unknown): string {
  if (typeof value !== "string") throw new TypeError("not text");
  return value;
}

function asNumber(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new TypeError("not a number");
  return value;
}

function asBoolean(value: unknown): boolean {
  if (typeof value !== "boolean") throw new TypeError("not a boolean");
  return value;
}

function asList(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new TypeError("not a list");
  return value;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new TypeError("not an object");
  return value;
}

const SERVER_INVITE_RESULTS = new Set(["invited", "already_invited", "has_account", "blocked"]);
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

function asNullableNumber(value: unknown): number | null {
  return value === null ? null : asNumber(value);
}

function asNullableText(value: unknown): string | null {
  return value === null ? null : asText(value);
}

function asSource(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 64) {
    throw new TypeError("not a source");
  }
  return value;
}

function toInviteList(value: unknown): InviteList {
  const body = asRecord(value);
  return {
    mode: asText(body.mode),
    signUpUrl: asText(body.signUpUrl),
    invites: asList(body.invites).map((item) => {
      const invite = asRecord(item);
      return { email: asText(invite.email), invitedAt: asNumber(invite.invitedAt) };
    }),
  };
}

function toInviteResults(value: unknown): { results: InviteOutcome[] } {
  const body = asRecord(value);
  return {
    results: asList(body.results).map((item) => {
      const row = asRecord(item);
      const result = asText(row.result);
      if (!SERVER_INVITE_RESULTS.has(result)) throw new TypeError("not an invite result");
      return { email: asText(row.email), result: result as InviteResult };
    }),
  };
}

function toCancelled(value: unknown): { cancelled: boolean } {
  return { cancelled: asBoolean(asRecord(value).cancelled) };
}

function toSubscription(value: unknown): PlanSubscription | null {
  if (value === null) return null;
  const row = asRecord(value);
  const status = asText(row.status);
  if (!SUBSCRIPTION_STATUSES.has(status)) throw new TypeError("not a subscription status");
  const plan = asText(row.plan);
  if (plan.length === 0 || plan.length > 64) throw new TypeError("not a plan");
  return {
    plan,
    status: status as PlanSubscription["status"],
    provider: asSource(row.provider),
    currentPeriodEnd: asNullableNumber(row.currentPeriodEnd),
    inForce: asBoolean(row.inForce),
    updatedAt: asNumber(row.updatedAt),
  };
}

function toStorage(value: unknown): StorageUsage {
  const row = asRecord(value);
  return {
    usedBytes: asNumber(row.usedBytes),
    capacityBytes: asNullableNumber(row.capacityBytes),
  };
}

function toPerson(value: unknown): Person {
  const row = asRecord(value);
  return {
    id: asText(row.id),
    email: asText(row.email),
    name: asText(row.name),
    createdAt: asNumber(row.createdAt),
    blocked: asBoolean(row.blocked),
    subscription: toSubscription(row.subscription),
    storage: toStorage(row.storage),
  };
}

function toPlanEvent(value: unknown): PlanEvent {
  const row = asRecord(value);
  const kind = asText(row.kind);
  if (!PLAN_EVENT_KINDS.has(kind)) throw new TypeError("not an event kind");
  return {
    id: asText(row.id),
    kind: kind as PlanEvent["kind"],
    source: asSource(row.source),
    plan: asText(row.plan),
    months: asNullableNumber(row.months),
    periodStart: asNullableNumber(row.periodStart),
    periodEnd: asNullableNumber(row.periodEnd),
    note: asNullableText(row.note),
    createdAt: asNumber(row.createdAt),
  };
}

function toPlanHistory(value: unknown): PlanHistory {
  const body = asRecord(value);
  const person = body.person;
  return {
    person: person === null ? null : toPerson(person),
    events: asList(body.events).map(toPlanEvent),
  };
}

function toGrantResult(value: unknown): PlanGrantResult {
  const result = asRecord(value).result;
  if (typeof result !== "string" || !GRANT_RESULTS.has(result)) {
    throw new TypeError("not a grant result");
  }
  return result as PlanGrantResult;
}

function toRevokeResult(value: unknown): PlanRevokeResult {
  const result = asRecord(value).result;
  if (typeof result !== "string" || !REVOKE_RESULTS.has(result)) {
    throw new TypeError("not a revoke result");
  }
  return result as PlanRevokeResult;
}

function toPeoplePage(value: unknown): PeoplePage {
  const body = asRecord(value);
  const nextCursor = body.nextCursor;
  if (nextCursor !== null && typeof nextCursor !== "string") {
    throw new TypeError("not a cursor");
  }
  return { people: asList(body.people).map(toPerson), nextCursor };
}

function toFound(value: unknown): { found: boolean } {
  return { found: asBoolean(asRecord(value).found) };
}

async function request<T>(
  path: string,
  parse: (value: unknown) => T,
  init: RequestInit = {},
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, { credentials: "same-origin", ...init });
  } catch {
    throw new OpsApiError(0, "network_error");
  }
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // Keep null so a non-JSON error body is still read by status only.
  }
  if (!response.ok) {
    const code = isRecord(body) && typeof body.error === "string" ? body.error : "";
    throw new OpsApiError(response.status, code);
  }
  try {
    return parse(body);
  } catch {
    throw new OpsApiError(response.status, "invalid_response");
  }
}

function post<T>(path: string, body: unknown, parse: (value: unknown) => T): Promise<T> {
  return request<T>(path, parse, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function listInvites(): Promise<InviteList> {
  return request("/api/ops/invites", toInviteList);
}

export function addInvites(emails: readonly string[]): Promise<{ results: InviteOutcome[] }> {
  return post("/api/ops/invites", { emails }, toInviteResults);
}

export function cancelInvite(email: string): Promise<{ cancelled: boolean }> {
  return post("/api/ops/invites/cancel", { email }, toCancelled);
}

export function listPeople(args: { cursor?: string; query?: string }): Promise<PeoplePage> {
  const params = new URLSearchParams();
  if (args.query) params.set("query", args.query);
  if (args.cursor) params.set("cursor", args.cursor);
  const query = params.toString();
  return request(`/api/ops/people${query ? `?${query}` : ""}`, toPeoplePage);
}

export function blockPerson(id: string): Promise<{ found: boolean }> {
  return post("/api/ops/people/block", { id }, toFound);
}

export function unblockPerson(id: string): Promise<{ found: boolean }> {
  return post("/api/ops/people/unblock", { id }, toFound);
}

export function grantPlan(input: PlanGrantInput): Promise<PlanGrantResult> {
  const body: Record<string, unknown> = {
    id: input.id,
    months: input.months,
    expectedUpdatedAt: input.expectedUpdatedAt,
  };
  if (input.note !== undefined) body.note = input.note;
  return post("/api/ops/people/plan", body, toGrantResult);
}

export function removePlan(input: {
  id: string;
  expectedUpdatedAt: number;
}): Promise<PlanRevokeResult> {
  return post(
    "/api/ops/people/plan/remove",
    { id: input.id, expectedUpdatedAt: input.expectedUpdatedAt },
    toRevokeResult,
  );
}

export function planHistory(id: string): Promise<PlanHistory> {
  return request(`/api/ops/people/plan-history?id=${encodeURIComponent(id)}`, toPlanHistory);
}

export function describeOpsError(error: unknown): string {
  if (error instanceof OpsApiError) {
    if (error.code === "api_not_linked") {
      return "Kaipu is not linked to ops yet, so invitations and accounts are unavailable.";
    }
    if (error.code === "api_failed") {
      return "Kaipu did not answer. Try again shortly.";
    }
    if (error.code === "invalid_request") {
      return "Some details were not accepted. Check them and try again.";
    }
    if (error.code === "invalid_response") {
      return "Kaipu ops sent an unexpected answer. Try again shortly.";
    }
    if (error.code === "session_required" || error.code === "forbidden") {
      return "Your operator session is no longer valid. Reload the page.";
    }
    if (error.code === "bad_origin") {
      return "This request came from another site and was refused.";
    }
  }
  return "Kaipu ops is unavailable. Try again shortly.";
}

export type AddressEntry = { raw: string; email: string; valid: boolean };

export function parseAddresses(text: string): AddressEntry[] {
  const seen = new Set<string>();
  const entries: AddressEntry[] = [];
  for (const part of text.split(/[\r\n,]+/)) {
    const raw = part.trim();
    if (!raw) continue;
    const email = raw.toLowerCase();
    if (seen.has(email)) continue;
    seen.add(email);
    entries.push({ raw, email, valid: isValidEmail(email) });
  }
  return entries;
}

export function inviteResultText(result: InviteResult): string {
  switch (result) {
    case "invited":
      return "Invited";
    case "already_invited":
      return "Already invited";
    case "has_account":
      return "Already has an account";
    case "blocked":
      return "Blocked";
    case "invalid":
      return "Not a valid email address";
  }
}

export function formatDate(timestamp: number): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "Unknown date";
  return date.toLocaleDateString("en", { year: "numeric", month: "short", day: "numeric" });
}

const PLAN_DATE_FORMAT = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

/** UTC plan dates: see features/ops-panel.md. */
export function formatPlanDate(timestamp: number): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "Unknown date";
  return PLAN_DATE_FORMAT.format(date);
}

export type PlanSummary = { plan: "Free" | "Pro"; detail: string | null };

export function isProSubscription(subscription: PlanSubscription | null): boolean {
  return subscription !== null && subscription.plan === "pro" && subscription.inForce;
}

export function canRemovePlan(subscription: PlanSubscription | null): boolean {
  return isProSubscription(subscription) && subscription?.provider === "manual";
}

export function planSummary(subscription: PlanSubscription | null): PlanSummary {
  if (!subscription) return { plan: "Free", detail: null };
  const isPro = isProSubscription(subscription);
  let plan: "Free" | "Pro" = "Free";
  let detail: string | null = null;
  if (isPro) {
    plan = "Pro";
    detail =
      subscription.currentPeriodEnd === null
        ? "No end date"
        : `Until ${formatPlanDate(subscription.currentPeriodEnd)}`;
  } else if (subscription.plan === "pro" && subscription.status !== "active") {
    detail = subscription.status === "canceled" ? "Pro canceled" : "Pro payment overdue";
  } else if (subscription.plan === "pro") {
    detail =
      subscription.currentPeriodEnd === null
        ? "Pro ended"
        : `Pro ended ${formatPlanDate(subscription.currentPeriodEnd)}`;
  }
  if (subscription.provider !== "manual") {
    detail = detail === null ? subscription.provider : `${detail} · ${subscription.provider}`;
  }
  return { plan, detail };
}

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB"];

export function formatBytesDecimal(bytes: number): string {
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1000 && unit < BYTE_UNITS.length - 1) {
    value /= 1000;
    unit += 1;
  }
  const decimals = unit === 0 || value >= 10 || Number.isInteger(value) ? 0 : 1;
  return `${value.toFixed(decimals)} ${BYTE_UNITS[unit]}`;
}

export function storageText(storage: StorageUsage): string {
  const used = formatBytesDecimal(storage.usedBytes);
  if (storage.capacityBytes === null) return used;
  return `${used} of ${formatBytesDecimal(storage.capacityBytes)}`;
}

export function planChangeText(kind: PlanEvent["kind"]): string {
  switch (kind) {
    case "granted":
      return "Given";
    case "renewed":
      return "Extended";
    case "revoked":
      return "Removed";
  }
}

export function planSourceText(source: string): string {
  if (source === "ops") return "Ops";
  if (source === "command") return "Command";
  return source;
}

export function planHistorySummary(events: readonly PlanEvent[]): string | null {
  if (events.length === 0) return null;
  const extensions = events.filter((event) => event.kind === "renewed").length;
  const extended =
    extensions === 0
      ? "Never extended."
      : extensions === 1
        ? "Extended once."
        : `Extended ${extensions} times.`;
  const grants = events.filter((event) => event.kind === "granted" || event.kind === "renewed");
  if (grants.length === 0 || grants.some((event) => event.months === null)) return extended;
  const months = grants.reduce((total, event) => total + (event.months ?? 0), 0);
  return `${extended} ${months} ${months === 1 ? "month" : "months"} given in total.`;
}

export function planResultMessage(result: PlanResult): string {
  switch (result) {
    case "granted":
      return "Pro given.";
    case "renewed":
      return "Pro extended.";
    case "revoked":
      return "Pro removed.";
    case "changed":
      return "This account's plan changed meanwhile. Check it and try again.";
    case "open_ended":
      return "This account already has Pro with no end date.";
    case "provider_owned":
      return "This account's plan is managed by a payment provider. Change it there.";
    case "not_found":
      return "That account no longer exists.";
  }
}

export function isPlanResultSuccess(result: PlanResult): boolean {
  return result === "granted" || result === "renewed" || result === "revoked";
}

export function updatePersonInList(
  people: readonly Person[] | null,
  id: string,
  person: Person | null,
): Person[] | null {
  if (people === null) return null;
  if (person === null) return people.filter((row) => row.id !== id);
  return people.map((row) => (row.id === id ? person : row));
}
