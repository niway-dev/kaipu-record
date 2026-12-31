/**
 * The operator API, `POST /ops/v1/<name>`: how the ops panel finds accounts. One shared secret,
 * `OPS_API_SECRET`, is the whole credential; with none, the routes answer as if they did not
 * exist. Answers carry `id`, `email` and `name`, and nothing here logs any of them.
 */
import {
  deriveEntitlements,
  isSubscriptionInForce,
  type EnforcedLimits,
  type Plan,
  type SubscriptionProvider,
  type SubscriptionStatus,
} from "@kaipu/domain/schemas";
import { z } from "zod";

import { components, internal } from "../_generated/api";
import { httpAction, type ActionCtx } from "../_generated/server";
import { notFound } from "./api/http";
import { clientAddress, tooManyRequests } from "./authRateLimit";
import { getEnv, getLimits, getOpsSecret } from "./env";
import { sha256Hex, timingSafeEqualText } from "./hash";
import { MAX_INVITES, normalizeEmail } from "./signupGate";
import { toSubscription } from "./subscriptionRows";

/** Failed attempts per caller address. The correct secret is never counted and never refused. */
const FAILURE_LIMIT = { windowMs: 60_000, max: 10 };
/** The kit asks for 100 at most per call; `apps/ops` splits a longer list. */
const MAX_IDS = 100;
const PEOPLE_PAGE_SIZE = 50;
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

type UserDoc = { _id: string; email: string; name: string; createdAt: number };

interface Person {
  id: string;
  email: string;
  name: string;
  createdAt: number;
  blocked: boolean;
  subscription: {
    plan: Plan;
    status: SubscriptionStatus;
    provider: SubscriptionProvider;
    currentPeriodEnd: number | null;
    inForce: boolean;
    updatedAt: number;
  } | null;
  storage: { usedBytes: number; capacityBytes: number | null };
}

interface AccountFact {
  blocked: boolean;
  subscription: {
    id: string;
    userId: string;
    plan: string;
    status: SubscriptionStatus;
    currentPeriodEnd: number | null;
    provider: SubscriptionProvider;
    providerRef: string | null;
    createdAt: number;
    updatedAt: number;
  } | null;
  usedBytes: number;
}

const toDirectoryUser = ({ _id, email, name }: UserDoc): DirectoryUser => ({
  id: _id,
  email,
  name,
});

const emailInput = z.string().max(320).transform(normalizeEmail).pipe(z.email());
const personId = z.string().min(1).max(128);
const planNote = z
  .string()
  .max(200)
  .optional()
  .transform((value) => {
    const trimmed = value?.trim();
    return trimmed ? trimmed : undefined;
  });
const grantMonths = z.union([z.number().int().min(1).max(36), z.null()]);

function toPerson(user: UserDoc, fact: AccountFact, limits: EnforcedLimits, now: Date): Person {
  const sub = fact.subscription ? toSubscription(fact.subscription) : null;
  return {
    id: user._id,
    email: user.email,
    name: user.name,
    createdAt: user.createdAt,
    blocked: fact.blocked,
    subscription: sub
      ? {
          plan: sub.plan,
          status: sub.status,
          provider: sub.provider,
          currentPeriodEnd: sub.currentPeriodEnd === null ? null : sub.currentPeriodEnd.getTime(),
          inForce: isSubscriptionInForce(sub, now),
          updatedAt: sub.updatedAt.getTime(),
        }
      : null,
    storage: {
      usedBytes: fact.usedBytes,
      capacityBytes: deriveEntitlements(sub, now, { cloudAccess: false, limits }).features
        .cloudStorageBytes,
    },
  };
}

/** One `accountFacts` query for the whole page, then the derived view of each person. */
async function toPeople(
  ctx: ActionCtx,
  users: UserDoc[],
  limits: EnforcedLimits,
): Promise<Person[]> {
  if (users.length === 0) return [];
  const facts = (await ctx.runQuery(internal.subscriptions.accountFacts, {
    accounts: users.map((user) => ({ userId: user._id, email: user.email })),
  })) as AccountFact[];
  const now = new Date();
  return users.map((user, index) => toPerson(user, facts[index]!, limits, now));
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
    key: `ops|${await sha256Hex(await clientAddress(request.headers))}`,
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

async function findRawByIds(ctx: ActionCtx, ids: string[]): Promise<UserDoc[]> {
  if (ids.length === 0) return [];
  // An id that is malformed or unknown is simply not found.
  const { page } = (await ctx.runQuery(components.betterAuth.adapter.findMany, {
    model: "user",
    where: [{ field: "_id", operator: "in", value: [...new Set(ids)] }],
    paginationOpts: { cursor: null, numItems: Math.min(Math.max(ids.length, 1), MAX_IDS) },
  })) as { page: UserDoc[] };
  return page;
}

async function findByIds(ctx: ActionCtx, ids: string[]): Promise<DirectoryUser[]> {
  if (ids.length === 0) return [];
  const page = await findRawByIds(ctx, ids);
  return page.map(toDirectoryUser);
}

async function findUserById(ctx: ActionCtx, id: string): Promise<UserDoc | null> {
  const [user] = await findRawByIds(ctx, [id]);
  return user ?? null;
}

/**
 * People whose email or name contains the text, ordered by email. A Convex search index matches
 * words and prefixes, not the middle of an address, so this reads the users a page at a time, in
 * email order, and stops at the tenth match. Null when it gave up at the deadline: half an answer
 * would read as the whole one.
 */
async function search(ctx: ActionCtx, text: string): Promise<UserDoc[] | null> {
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
        ? { users: users.map(toDirectoryUser) }
        : answer({ error: { message: "Search timed out" } }, { status: 503 });
    }),
  },
  {
    path: "/ops/v1/invites.list",
    handler: opsRoute(z.object({}).strict(), async (ctx): Promise<object> => {
      const env = getEnv();
      const invites: Array<{ email: string; invitedAt: number }> = await ctx.runQuery(
        internal.accessRules.pending,
        {},
      );
      return { mode: env.signup.mode, signUpUrl: `${env.siteUrl}/auth/signup`, invites };
    }),
  },
  {
    path: "/ops/v1/invites.add",
    handler: opsRoute(
      z.object({ emails: z.array(emailInput).min(1).max(MAX_INVITES) }).strict(),
      async (ctx, { emails }): Promise<object> => {
        const results: Array<{ email: string; result: string }> = (
          await ctx.runMutation(internal.accessRules.invite, { emails })
        ).results;
        return { results };
      },
    ),
  },
  {
    path: "/ops/v1/invites.cancel",
    handler: opsRoute(
      z.object({ email: emailInput }).strict(),
      async (ctx, { email }): Promise<object> => {
        return await ctx.runMutation(internal.accessRules.cancel, { email });
      },
    ),
  },
  {
    path: "/ops/v1/people.list",
    handler: opsRoute(
      z
        .object({
          cursor: z.string().max(2048).optional(),
          query: z.string().max(320).optional(),
        })
        .strict(),
      async (ctx, { cursor, query }): Promise<object | Response> => {
        const limits = getLimits();
        if (query !== undefined) {
          const found = await search(ctx, query);
          if (!found) {
            return answer({ error: { message: "Search timed out" } }, { status: 503 });
          }
          return {
            people: await toPeople(ctx, found, limits),
            nextCursor: null,
          };
        }
        const result = (await ctx.runQuery(components.betterAuth.adapter.findMany, {
          model: "user",
          sortBy: { field: "email", direction: "asc" },
          paginationOpts: { cursor: cursor ?? null, numItems: PEOPLE_PAGE_SIZE },
        })) as { page: UserDoc[]; isDone: boolean; continueCursor: string };
        return {
          people: await toPeople(ctx, result.page, limits),
          nextCursor: result.isDone ? null : result.continueCursor,
        };
      },
    ),
  },
  {
    path: "/ops/v1/people.block",
    handler: opsRoute(
      z.object({ id: z.string().max(128) }).strict(),
      async (ctx, { id }): Promise<object> => {
        return await ctx.runMutation(internal.accessRules.block, { userId: id });
      },
    ),
  },
  {
    path: "/ops/v1/people.unblock",
    handler: opsRoute(
      z.object({ id: z.string().max(128) }).strict(),
      async (ctx, { id }): Promise<object> => {
        return await ctx.runMutation(internal.accessRules.unblock, { userId: id });
      },
    ),
  },
  {
    path: "/ops/v1/people.grantPlan",
    handler: opsRoute(
      z
        .object({
          id: personId,
          months: grantMonths,
          note: planNote,
          expectedUpdatedAt: z.union([z.number(), z.null()]),
        })
        .strict(),
      async (ctx, { id, months, note, expectedUpdatedAt }): Promise<object> => {
        return await ctx.runMutation(internal.subscriptions.grantPlan, {
          userId: id,
          months,
          ...(note === undefined ? {} : { note }),
          expectedUpdatedAt,
        });
      },
    ),
  },
  {
    path: "/ops/v1/people.revokePlan",
    handler: opsRoute(
      z
        .object({
          id: personId,
          expectedUpdatedAt: z.number(),
        })
        .strict(),
      async (ctx, { id, expectedUpdatedAt }): Promise<object> => {
        return await ctx.runMutation(internal.subscriptions.revokePlan, {
          userId: id,
          expectedUpdatedAt,
        });
      },
    ),
  },
  {
    path: "/ops/v1/people.planHistory",
    handler: opsRoute(z.object({ id: personId }).strict(), async (ctx, { id }): Promise<object> => {
      const user = await findUserById(ctx, id);
      if (!user) return { person: null, events: [] };
      const limits = getLimits();
      const [person] = await toPeople(ctx, [user], limits);
      const events = await ctx.runQuery(internal.subscriptions.history, { userId: id });
      return { person, events };
    }),
  },
];
