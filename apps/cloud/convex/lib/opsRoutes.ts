/**
 * The operator API, `POST /ops/v1/<name>`: how the ops panel finds accounts. One shared secret,
 * `OPS_API_SECRET`, is the whole credential; with none, the routes answer as if they did not
 * exist. Answers carry `id`, `email` and `name`, and nothing here logs any of them.
 */
import { z } from "zod";

import { components, internal } from "../_generated/api";
import { httpAction, type ActionCtx } from "../_generated/server";
import { notFound } from "./api/http";
import { clientAddress, tooManyRequests } from "./authRateLimit";
import { getOpsSecret } from "./env";
import { sha256Hex } from "./hash";

/** Failed attempts per caller address. The correct secret is never counted and never refused. */
const FAILURE_LIMIT = { windowMs: 60_000, max: 10 };
/** The kit asks for 100 at most per call; `apps/ops` splits a longer list. */
const MAX_IDS = 100;
const SEARCH_LIMIT = 10;
/** Shorter text matches almost everyone and would list accounts nobody asked for. */
const SEARCH_MIN_LENGTH = 2;
/** Each page is one query, so this is what one transaction reads. */
export const SEARCH_PAGE_SIZE = 500;
/**
 * How long a search keeps reading: `apps/ops` stops waiting at 5 s (kaipu-people.ts). A bound on
 * time, not on pages, so no account is ever left out of an answer somebody reads.
 */
export const SEARCH_DEADLINE_MS = 5_000;

interface DirectoryUser {
  id: string;
  email: string;
  name: string;
}

type UserDoc = { _id: string; email: string; name: string };

const toDirectoryUser = ({ _id, email, name }: UserDoc): DirectoryUser => ({
  id: _id,
  email,
  name,
});

/** Both sides are hashed first, so the time taken says nothing about where they differ. */
async function timingSafeEqualText(a: string, b: string): Promise<boolean> {
  const [left, right] = await Promise.all([sha256Hex(a), sha256Hex(b)]);
  let difference = 0;
  for (let i = 0; i < left.length; i++) difference |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return difference === 0;
}

function answer(body: object, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("Cache-Control", "no-store");
  return Response.json(body, { ...init, headers });
}

/**
 * Null when the caller may continue, else the refusal. Failures are counted, but a correct secret
 * passes however many came before it: callers can share an address, so blocking one would let a
 * stranger lock the ops panel out. The secret's length is what stops guessing.
 */
async function refuseOpsCaller(ctx: ActionCtx, request: Request): Promise<Response | null> {
  const secret = getOpsSecret();
  if (!secret) return notFound();

  const header = request.headers.get("authorization") ?? "";
  const token = /^\s*bearer\s+(\S+)\s*$/i.exec(header)?.[1] ?? "";
  if (await timingSafeEqualText(token, secret)) return null;

  const verdict = await ctx.runMutation(internal.rateLimits.consume, {
    key: `ops|${await sha256Hex(clientAddress(request.headers))}`,
    ...FAILURE_LIMIT,
  });
  if (!verdict.ok) return tooManyRequests(verdict.retryAfterMs);
  return answer(
    { error: { message: "Unauthorized" } },
    { status: 401, headers: { "WWW-Authenticate": "Bearer" } },
  );
}

function opsRoute<Schema extends z.ZodType>(
  input: Schema,
  run: (ctx: ActionCtx, input: z.output<Schema>) => Promise<object | Response>,
) {
  return httpAction(async (ctx, request) => {
    const refusal = await refuseOpsCaller(ctx, request);
    if (refusal) return refusal;
    const body = input.safeParse(await request.json().catch(() => null));
    // No detail: a Zod issue can name a field, and the caller is our own Worker.
    if (!body.success) return answer({ error: { message: "Invalid request" } }, { status: 400 });
    const result = await run(ctx, body.data);
    return result instanceof Response ? result : answer(result);
  });
}

async function findByEmail(ctx: ActionCtx, email: string): Promise<DirectoryUser | null> {
  const user = (await ctx.runQuery(components.betterAuth.adapter.findOne, {
    model: "user",
    where: [{ field: "email", value: email.trim().toLowerCase() }],
  })) as UserDoc | null;
  return user ? toDirectoryUser(user) : null;
}

async function findByIds(ctx: ActionCtx, ids: string[]): Promise<DirectoryUser[]> {
  if (ids.length === 0) return [];
  // An id that is malformed or unknown is simply not found.
  const { page } = (await ctx.runQuery(components.betterAuth.adapter.findMany, {
    model: "user",
    where: [{ field: "_id", operator: "in", value: [...new Set(ids)] }],
    paginationOpts: { cursor: null, numItems: MAX_IDS },
  })) as { page: UserDoc[] };
  return page.map(toDirectoryUser);
}

/**
 * People whose email or name contains the text, ordered by email. A Convex search index matches
 * words and prefixes, not the middle of an address, so this reads the users a page at a time, in
 * email order, and stops at the tenth match. Null when it gave up at the deadline: half an answer
 * would read as the whole one.
 */
async function search(ctx: ActionCtx, text: string): Promise<DirectoryUser[] | null> {
  const needle = text.trim().toLowerCase();
  if (needle.length < SEARCH_MIN_LENGTH) return [];

  const found: DirectoryUser[] = [];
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
      if (matches && found.length < SEARCH_LIMIT) found.push(toDirectoryUser(user));
    }
    ({ isDone, continueCursor: cursor } = result);
  }
  return found;
}

export const opsRoutes = [
  {
    path: "/ops/v1/users.findByEmail",
    handler: opsRoute(z.object({ email: z.string().max(320) }), async (ctx, { email }) => ({
      user: await findByEmail(ctx, email),
    })),
  },
  {
    path: "/ops/v1/users.findByIds",
    handler: opsRoute(
      z.object({ ids: z.array(z.string().max(128)).max(MAX_IDS) }),
      async (ctx, { ids }) => ({ users: await findByIds(ctx, ids) }),
    ),
  },
  {
    path: "/ops/v1/users.search",
    handler: opsRoute(z.object({ query: z.string().max(320) }), async (ctx, { query }) => {
      const users = await search(ctx, query);
      return users
        ? { users }
        : answer({ error: { message: "Search timed out" } }, { status: 503 });
    }),
  },
];
