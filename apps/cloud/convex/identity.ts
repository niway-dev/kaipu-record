/**
 * Who is calling the Admin Kit routes under `/api/admin-kit/*`.
 *
 * Tokens are built per request from the deployment variables: a missing, short or padded token
 * never breaks `http.ts` loading, and never matches an account. The `convexIdentity` half looks
 * people up only: no Better Auth session or `ADMIN_USER_IDS` entry grants admin on the global
 * operator routes, keeping them separate from desktop Admin Mode.
 */
import { KitError, type IdentityPort, type IdentityUserRef } from "niway-admin-kit";
import { tokenIdentity, type IdentityToken } from "niway-admin-kit/adapters/token";
import { convexIdentity, type ConvexKitCtx } from "niway-admin-kit-convex";

import type { ActionCtx } from "./_generated/server";
import { getAdminKitToken, getOpsSecret } from "./lib/env";
import { findByEmail, findRawByIds, findUserById, search } from "./lib/userDirectory";

export type AdminKitCtx = ConvexKitCtx<ActionCtx>;

/** The kit asks for 100 at most per lookup call. */
const LOOKUP_BATCH = 100;

function tokens(): IdentityToken[] {
  const entries: IdentityToken[] = [];
  const ops = getOpsSecret();
  if (ops) entries.push({ name: "ops", token: ops });
  const operator = getAdminKitToken();
  if (operator && operator !== ops) entries.push({ name: "operator", token: operator });
  return entries;
}

function toUserRef(user: { id: string; email: string; name: string }): IdentityUserRef {
  return { id: user.id, email: user.email, name: user.name };
}

const people = convexIdentity<AdminKitCtx>({
  // Lookups only: no session provider turns a caller into an admin here.
  getUser: async () => null,
  async findUserById(ctx, id) {
    try {
      const user = await findUserById(ctx, id);
      return user ? { id: user._id, email: user.email, name: user.name } : null;
    } catch {
      return null;
    }
  },
  async findUserByEmail(ctx, email) {
    try {
      const user = await findByEmail(ctx, email);
      return user ? toUserRef(user) : null;
    } catch {
      return null;
    }
  },
  async findUsersByIds(ctx, ids) {
    try {
      const users: IdentityUserRef[] = [];
      const unique = [...new Set(ids)];
      for (let index = 0; index < unique.length; index += LOOKUP_BATCH) {
        const raw = await findRawByIds(ctx, unique.slice(index, index + LOOKUP_BATCH));
        for (const user of raw) users.push({ id: user._id, email: user.email, name: user.name });
      }
      return users;
    } catch {
      // The grants list still opens when a directory lookup fails: names come back empty.
      return [];
    }
  },
  async searchUsers(ctx, query, limit) {
    const found = await search(ctx, query);
    if (found === null) {
      throw new KitError(
        "BAD_REQUEST",
        "USER_LOOKUP_FAILED",
        "Kaipu could not be searched. Try again.",
      );
    }
    return found.slice(0, limit).map((user) => ({
      id: user._id,
      email: user.email,
      name: user.name,
    }));
  },
});

export const identity: IdentityPort<AdminKitCtx> = {
  ...people,
  id: "kaipu",
  async getUser(ctx, options) {
    const entries = tokens();
    if (entries.length === 0) return null;
    try {
      const provider = tokenIdentity<AdminKitCtx>({
        tokens: entries,
        request: (current) => current.request,
      });
      const user = await provider.getUser(ctx, options);
      if (user) return user;
    } catch {
      // An unusable token value matches nobody; it never fails the request or the router.
    }
    return people.getUser(ctx, options);
  },
};
