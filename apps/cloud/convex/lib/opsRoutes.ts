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
import {
  findByEmail,
  findByIds,
  findUserById,
  MAX_IDS,
  SEARCH_DEADLINE_MS,
  SEARCH_PAGE_SIZE,
  search,
  toDirectoryUser,
  type UserDoc,
} from "./userDirectory";

export { SEARCH_DEADLINE_MS, SEARCH_PAGE_SIZE };

/** Failed attempts per caller address. The correct secret is never counted and never refused. */
const FAILURE_LIMIT = { windowMs: 60_000, max: 10 };
const PEOPLE_PAGE_SIZE = 50;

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
