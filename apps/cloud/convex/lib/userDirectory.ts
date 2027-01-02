/**
 * Better Auth user lookups over the `betterAuth` component, shared by the `/ops/v1/users.*`
 * routes and the Admin Kit identity lookups.
 */
import { components } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";

/** The kit asks for 100 at most per call; `apps/ops` splits a longer list. */
export const MAX_IDS = 100;
export const SEARCH_LIMIT = 10;
/** Shorter text matches almost everyone and would list accounts nobody asked for. */
export const SEARCH_MIN_LENGTH = 2;
/** Each page is one query, so this is what one transaction reads. */
export const SEARCH_PAGE_SIZE = 500;
/**
 * How long a search keeps reading: `apps/ops` stops waiting at 5 s (kaipu-people.ts). A bound on
 * time, not on pages, so no account is ever left out of an answer somebody reads.
 */
export const SEARCH_DEADLINE_MS = 5_000;

export interface DirectoryUser {
  id: string;
  email: string;
  name: string;
}

export type UserDoc = { _id: string; email: string; name: string; createdAt: number };

export const toDirectoryUser = ({ _id, email, name }: UserDoc): DirectoryUser => ({
  id: _id,
  email,
  name,
});

export async function findByEmail(ctx: ActionCtx, email: string): Promise<DirectoryUser | null> {
  const user = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
    model: "user",
    where: [{ field: "email", value: email.trim().toLowerCase() }],
  })) as UserDoc | null;
  return user ? toDirectoryUser(user) : null;
}

export async function findRawByIds(ctx: ActionCtx, ids: string[]): Promise<UserDoc[]> {
  if (ids.length === 0) return [];
  // An id that is malformed or unknown is simply not found.
  const { page } = (await ctx.runQuery(components.betterAuth.adapter.findMany, {
    model: "user",
    where: [{ field: "_id", operator: "in", value: [...new Set(ids)] }],
    paginationOpts: { cursor: null, numItems: Math.min(Math.max(ids.length, 1), MAX_IDS) },
  })) as { page: UserDoc[] };
  return page;
}

export async function findByIds(ctx: ActionCtx, ids: string[]): Promise<DirectoryUser[]> {
  if (ids.length === 0) return [];
  const page = await findRawByIds(ctx, ids);
  return page.map(toDirectoryUser);
}

export async function findUserById(ctx: ActionCtx, id: string): Promise<UserDoc | null> {
  const [user] = await findRawByIds(ctx, [id]);
  return user ?? null;
}

/**
 * People whose email or name contains the text, ordered by email. A Convex search index matches
 * words and prefixes, not the middle of an address, so this reads the users a page at a time, in
 * email order, and stops at the tenth match. Null when it gave up at the deadline: half an answer
 * would read as the whole one.
 */
export async function search(ctx: ActionCtx, text: string): Promise<UserDoc[] | null> {
  const needle = text.trim().toLowerCase();
  if (needle.length < SEARCH_MIN_LENGTH) return [];

  const found: UserDoc[] = [];
  let cursor: string | null = null;
  let isDone = false;
  const deadline = Date.now() + SEARCH_DEADLINE_MS;
  while (!isDone && found.length < SEARCH_LIMIT) {
    if (cursor !== null && Date.now() >= deadline) {
      console.error(`ops: users.search gave up after ${SEARCH_DEADLINE_MS} ms`);
      return null;
    }
    const result = (await ctx.runQuery(components.betterAuth.adapter.findMany, {
      model: "user",
      sortBy: { field: "email", direction: "asc" },
      paginationOpts: { cursor, numItems: SEARCH_PAGE_SIZE },
    })) as { page: UserDoc[]; isDone: boolean; continueCursor: string };
    for (const user of result.page) {
      const matches =
        user.email.toLowerCase().includes(needle) || user.name.toLowerCase().includes(needle);
      if (matches && found.length < SEARCH_LIMIT) found.push(user);
    }
    ({ isDone, continueCursor: cursor } = result);
  }
  return found;
}
