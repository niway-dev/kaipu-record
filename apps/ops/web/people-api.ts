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

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, { credentials: "same-origin", ...init });
  } catch {
    throw new OpsApiError(0, "network_error");
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const code =
      typeof body === "object" &&
      body !== null &&
      "error" in body &&
      typeof (body as { error: unknown }).error === "string"
        ? (body as { error: string }).error
        : "";
    throw new OpsApiError(response.status, code);
  }
  return body as T;
}

function post<T>(path: string, body: unknown): Promise<T> {
  return request<T>(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function listInvites(): Promise<InviteList> {
  return request<InviteList>("/api/ops/invites");
}

export function addInvites(emails: readonly string[]): Promise<{ results: InviteOutcome[] }> {
  return post<{ results: InviteOutcome[] }>("/api/ops/invites", { emails });
}

export function cancelInvite(email: string): Promise<{ cancelled: boolean }> {
  return post<{ cancelled: boolean }>("/api/ops/invites/cancel", { email });
}

export function listPeople(args: { cursor?: string; query?: string }): Promise<PeoplePage> {
  const params = new URLSearchParams();
  if (args.query) params.set("query", args.query);
  if (args.cursor) params.set("cursor", args.cursor);
  const query = params.toString();
  return request<PeoplePage>(`/api/ops/people${query ? `?${query}` : ""}`);
}

export function blockPerson(id: string): Promise<{ found: boolean }> {
  return post<{ found: boolean }>("/api/ops/people/block", { id });
}

export function unblockPerson(id: string): Promise<{ found: boolean }> {
  return post<{ found: boolean }>("/api/ops/people/unblock", { id });
}

export function describeOpsError(error: unknown): string {
  if (error instanceof OpsApiError) {
    if (error.code === "api_not_linked") {
      return "Kaipu is not linked to ops yet, so invitations and accounts are unavailable.";
    }
    if (error.code === "api_failed") {
      return "Kaipu did not answer. Try again shortly.";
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

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type AddressEntry = { raw: string; email: string; valid: boolean };

/** Comma or line separated addresses, trimmed, lowercased and without repeats. */
export function parseAddresses(text: string): AddressEntry[] {
  const seen = new Set<string>();
  const entries: AddressEntry[] = [];
  for (const part of text.split(/[\r\n,]+/)) {
    const raw = part.trim();
    if (!raw) continue;
    const email = raw.toLowerCase();
    if (seen.has(email)) continue;
    seen.add(email);
    entries.push({ raw, email, valid: EMAIL.test(email) });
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
