import { KitError } from "niway-admin-kit";
import type { IdentityUserRef } from "niway-admin-kit";
import type { betterAuthHost } from "niway-admin-kit/adapters/better-auth";
import { isLoopbackHttpOrigin } from "./access";
import { opsApiSecret } from "./ops-secret";

export type KaipuUsersEnv = { KAIPU_API_URL?: string; OPS_API_SECRET?: string };

export type KaipuInvite = { email: string; invitedAt: number };
export type KaipuInviteList = {
  mode: string;
  signUpUrl: string;
  invites: KaipuInvite[];
};
export type KaipuInviteResult = "invited" | "already_invited" | "has_account" | "blocked";
export type KaipuInviteAdd = { results: Array<{ email: string; result: KaipuInviteResult }> };
export type KaipuPerson = {
  id: string;
  email: string;
  name: string;
  createdAt: number;
  blocked: boolean;
};
export type KaipuPeopleList = { people: KaipuPerson[]; nextCursor: string | null };

/** The API's `/ops/v1/*` routes (apps/cloud/convex/lib/opsRoutes.ts). */
export type KaipuUsers = {
  findByEmail(email: string): Promise<IdentityUserRef | null>;
  findByIds(ids: readonly string[]): Promise<IdentityUserRef[]>;
  search(query: string): Promise<IdentityUserRef[]>;
  listInvites(): Promise<KaipuInviteList>;
  addInvites(emails: readonly string[]): Promise<KaipuInviteAdd>;
  cancelInvite(email: string): Promise<{ cancelled: boolean }>;
  listPeople(args: { cursor?: string; query?: string }): Promise<KaipuPeopleList>;
  blockPerson(id: string): Promise<{ found: boolean }>;
  unblockPerson(id: string): Promise<{ found: boolean }>;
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
/** The most ids `users.findByIds` takes; the panel can list more people than that. */
const MAX_IDS = 100;
const INVITE_RESULTS = new Set(["invited", "already_invited", "has_account", "blocked"]);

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

/** Only the three fields, whatever else an answer carries. */
function toUser(value: unknown): IdentityUserRef {
  return {
    id: toText(field(value, "id")),
    email: toText(field(value, "email")),
    name: toText(field(value, "name")),
  };
}

function toUsers(body: unknown): IdentityUserRef[] {
  return toList(field(body, "users")).map(toUser);
}

function toInviteResult(value: unknown): KaipuInviteResult {
  if (typeof value !== "string" || !INVITE_RESULTS.has(value)) {
    throw new TypeError("not an invite result");
  }
  return value as KaipuInviteResult;
}

function toInviteList(body: unknown): KaipuInviteList {
  return {
    mode: toText(field(body, "mode")),
    signUpUrl: toText(field(body, "signUpUrl")),
    invites: toList(field(body, "invites")).map((invite) => ({
      email: toText(field(invite, "email")),
      invitedAt: toNumber(field(invite, "invitedAt")),
    })),
  };
}

function toInviteResults(body: unknown): KaipuInviteAdd {
  return {
    results: toList(field(body, "results")).map((row) => ({
      email: toText(field(row, "email")),
      result: toInviteResult(field(row, "result")),
    })),
  };
}

function toPerson(value: unknown): KaipuPerson {
  return {
    id: toText(field(value, "id")),
    email: toText(field(value, "email")),
    name: toText(field(value, "name")),
    createdAt: toNumber(field(value, "createdAt")),
    blocked: toBoolean(field(value, "blocked")),
  };
}

function toPeopleList(body: unknown): KaipuPeopleList {
  const nextCursor = field(body, "nextCursor");
  if (nextCursor !== null && typeof nextCursor !== "string") {
    throw new TypeError("not a cursor");
  }
  return { people: toList(field(body, "people")).map(toPerson), nextCursor };
}

const toCancelled = (body: unknown) => ({ cancelled: toBoolean(field(body, "cancelled")) });
const toFound = (body: unknown) => ({ found: toBoolean(field(body, "found")) });

/**
 * The origin of a bare `https` one, or of a loopback `http` one. A path, query, fragment or user
 * would change where the secret goes, so null.
 */
function bareOrigin(address: string): string | null {
  if (!URL.canParse(address)) return null;
  const url = new URL(address);
  if (url.protocol !== "https:" && !isLoopbackHttpOrigin(address)) return null;
  // Compared as a whole: a bare `?` or `#` leaves `search` and `hash` empty.
  return url.href === `${url.origin}/` ? url.origin : null;
}

/** Asks the API over HTTPS, or `undefined` when the link is not set up. */
export function kaipuUsersClient(env: KaipuUsersEnv): KaipuUsers | undefined {
  const address = env.KAIPU_API_URL?.trim();
  const secret = opsApiSecret(env);
  if (!address || !secret) return undefined;
  const origin = bareOrigin(address);
  if (!origin) {
    console.error("ops: KAIPU_API_URL must be a bare https origin, so nobody can be looked up");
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
    findByEmail: (email) =>
      ask("users.findByEmail", { email }, (body) => {
        const user = field(body, "user");
        return user === null ? null : toUser(user);
      }),
    async findByIds(ids) {
      const found: IdentityUserRef[] = [];
      for (let from = 0; from < ids.length; from += MAX_IDS) {
        const batch = ids.slice(from, from + MAX_IDS);
        found.push(...(await ask("users.findByIds", { ids: batch }, toUsers)));
      }
      return found;
    },
    search: (query) => ask("users.search", { query }, toUsers),
    listInvites: () => ask("invites.list", {}, toInviteList),
    addInvites: (emails) => ask("invites.add", { emails: [...emails] }, toInviteResults),
    cancelInvite: (email) => ask("invites.cancel", { email }, toCancelled),
    listPeople: (args) => {
      const payload: { cursor?: string; query?: string } = {};
      if (args.cursor !== undefined) payload.cursor = args.cursor;
      if (args.query !== undefined) payload.query = args.query;
      return ask("people.list", payload, toPeopleList);
    },
    blockPerson: (id) => ask("people.block", { id }, toFound),
    unblockPerson: (id) => ask("people.unblock", { id }, toFound),
  };
}

type Host = typeof betterAuthHost;

const logFailure = (what: string, error: unknown) =>
  console.error(`ops: user ${what} failed`, error instanceof Error ? error.name : "error");

/**
 * The operator signs in from ops' own database; the people a flag is for are Kaipu accounts, so
 * only the lookups change. Without the link nobody is found.
 */
export function kaipuPeople(users: KaipuUsers | undefined, host: Host): Host {
  const findByIds = async (ids: readonly string[]) => (users ? users.findByIds(ids) : []);
  return {
    ...host,
    findUserByEmail: async (_ctx, email) => (await users?.findByEmail(email)) ?? null,
    findUserById: async (_ctx, id) => (await findByIds([id]))[0] ?? null,
    // The list must still open, and "Remove" still work, when the API cannot name the people in it.
    findUsersByIds: (_ctx, ids) =>
      findByIds(ids).catch((error: unknown) => {
        logFailure("lookup", error);
        return [];
      }),
    // Always replaced: the host's own search would offer ops' operators. Undefined hides the picker.
    searchUsers:
      users &&
      (async (_ctx, query, limit) => {
        try {
          return (await users.search(query)).slice(0, limit);
        } catch (error) {
          logFailure("search", error);
          // A `KitError` reaches the picker as words; an empty list would read as "nobody".
          throw new KitError(
            "BAD_REQUEST",
            "USER_LOOKUP_FAILED",
            "Kaipu could not be searched. Try again.",
          );
        }
      }),
  };
}
