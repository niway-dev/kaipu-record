/** Identity for `/api/admin-kit/*`: per-request operator tokens and directory lookups. See features/ops-panel.md. */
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
      return (await provider.getUser(ctx, options)) ?? (await people.getUser(ctx, options));
    } catch {
      return null;
    }
  },
};
