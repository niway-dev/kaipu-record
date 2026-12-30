import { KitError } from "niway-admin-kit";
import type { IdentityUserRef } from "niway-admin-kit";
import type { betterAuthHost } from "niway-admin-kit/adapters/better-auth";
import { isLoopbackHttpOrigin } from "./access";
import { opsApiSecret } from "./ops-secret";

export type KaipuUsersEnv = { KAIPU_API_URL?: string; OPS_API_SECRET?: string };

/** The API's `/ops/v1/*` routes (apps/cloud/convex/lib/opsRoutes.ts). */
export type KaipuUsers = {
  findByEmail(email: string): Promise<IdentityUserRef | null>;
  findByIds(ids: readonly string[]): Promise<IdentityUserRef[]>;
  search(query: string): Promise<IdentityUserRef[]>;
};

const TIMEOUT_MS = 5_000;
/** The most ids `users.findByIds` takes; the panel can list more people than that. */
const MAX_IDS = 100;

/** Only the three fields, whatever else an answer carries. */
function toUser(value: unknown): IdentityUserRef {
  const { id, email, name } = (value ?? {}) as Record<string, unknown>;
  if (typeof id !== "string" || typeof email !== "string" || typeof name !== "string") {
    throw new TypeError("not a user");
  }
  return { id, email, name };
}

function toUsers(body: unknown): IdentityUserRef[] {
  return (body as { users: unknown[] }).users.map(toUser);
}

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

  async function ask(route: string, body: object): Promise<unknown> {
    const response = await fetch(`${origin}/ops/v1/${route}`, {
      method: "POST",
      headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      // The secret goes to this address and no other one.
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      console.error(`ops: ${route} answered ${response.status}`);
      throw new Error("the API refused the lookup");
    }
    return response.json();
  }

  return {
    async findByEmail(email) {
      const { user } = (await ask("users.findByEmail", { email })) as { user: unknown };
      return user === null ? null : toUser(user);
    },
    async findByIds(ids) {
      const found: IdentityUserRef[] = [];
      for (let from = 0; from < ids.length; from += MAX_IDS) {
        const batch = ids.slice(from, from + MAX_IDS);
        found.push(...toUsers(await ask("users.findByIds", { ids: batch })));
      }
      return found;
    },
    search: async (query) => toUsers(await ask("users.search", { query })),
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
