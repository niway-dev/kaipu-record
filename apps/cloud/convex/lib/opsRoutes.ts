/**
 * The operator API, `POST /ops/v1/<name>`: Kaipu's own plan changes, which Admin Kit knows nothing
 * about. Accounts, invitations and blocking are its People add-on (lib/people.ts). One shared
 * secret, `OPS_API_SECRET`, is the whole credential; with none, the routes answer as if they did
 * not exist. Nothing here logs an id, an email or a name.
 */
import { z } from "zod";

import { internal } from "../_generated/api";
import { httpAction, type ActionCtx } from "../_generated/server";
import { notFound } from "./api/http";
import { clientAddress, tooManyRequests } from "./authRateLimit";
import { getOpsSecret } from "./env";
import { sha256Hex, timingSafeEqualText } from "./hash";
import { personFacts } from "./personFacts";
import { findUserById, toDirectoryUser } from "./userDirectory";

/** Failed attempts per caller address. The correct secret is never counted and never refused. */
const FAILURE_LIMIT = { windowMs: 60_000, max: 10 };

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
      const [facts] = await personFacts(ctx, [id]);
      const events = await ctx.runQuery(internal.subscriptions.history, { userId: id });
      return { person: { ...toDirectoryUser(user), ...facts }, events };
    }),
  },
];
