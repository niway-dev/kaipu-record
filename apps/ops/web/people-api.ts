import { isValidEmail } from "../shared/email";

export type Invite = { email: string; invitedAt: number };
export type InviteList = { mode: string; signUpUrl: string; invites: Invite[] };
export type InviteResult = "invited" | "already_invited" | "has_account" | "blocked" | "invalid";
export type InviteOutcome = { email: string; result: InviteResult };
export type Person = {
  id: string;
  email: string;
  name: string;
  createdAt: number;
  blocked: boolean;
};
export type PeoplePage = { people: Person[]; nextCursor: string | null };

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

function toPerson(value: unknown): Person {
  const row = asRecord(value);
  return {
    id: asText(row.id),
    email: asText(row.email),
    name: asText(row.name),
    createdAt: asNumber(row.createdAt),
    blocked: asBoolean(row.blocked),
  };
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
