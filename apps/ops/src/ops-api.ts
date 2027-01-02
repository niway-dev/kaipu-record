import type { Context, Hono, MiddlewareHandler } from "hono";
import { isOperatorEmail } from "./access";
import type { AccessClaims } from "./access";
import { KaipuApiError, kaipuPlansClient } from "./kaipu-people";
import type { Env } from "./worker";

export type AppEnv = { Bindings: Env; Variables: { access: AccessClaims } };
export type App = Hono<AppEnv>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const requireOperator: MiddlewareHandler<AppEnv> = async (c, next) => {
  const email = c.get("access").email;
  if (!isOperatorEmail(c.env, email)) return c.json({ error: "forbidden", email }, 403);
  return next();
};

/** Writes must come from an origin we serve. */
export const sameOrigin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const method = c.req.method;
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return next();
  const origin = c.req.header("origin");
  const allowed = new Set([new URL(c.req.url).origin]);
  try {
    allowed.add(new URL(c.env.OPS_ORIGIN).origin);
  } catch {
    // An unusable OPS_ORIGIN leaves only the request's own origin.
  }
  if (!origin || !allowed.has(origin)) return c.json({ error: "bad_origin" }, 403);
  return next();
};

const invalid = (c: Context<AppEnv>) => c.json({ error: "invalid_request" }, 400);

async function jsonObject(c: Context<AppEnv>): Promise<Record<string, unknown> | null> {
  try {
    const value: unknown = await c.req.json();
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

function apiFailed(c: Context<AppEnv>, error: unknown) {
  if (error instanceof KaipuApiError && error.status === 400) {
    return c.json({ error: "invalid_request" }, 400);
  }
  const route = error instanceof KaipuApiError ? error.route : "unknown";
  const status = error instanceof KaipuApiError ? error.status : 0;
  if (!(error instanceof KaipuApiError)) {
    console.error("ops: API request failed", error instanceof Error ? error.name : "error");
  }
  return c.json({ error: "api_failed", route, status }, 502);
}

const notLinked = (c: Context<AppEnv>) => c.json({ error: "api_not_linked" }, 503);

const isPersonId = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0 && value.length <= 128;
const isMonths = (value: unknown): value is number | null =>
  value === null ||
  (typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 36);
const isTimestamp = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
const isNullableTimestamp = (value: unknown): value is number | null =>
  value === null || isTimestamp(value);

export function registerOpsApi(app: App) {
  app.use("/api/ops/*", sameOrigin);

  app.get("/api/ops/session", (c) => c.json({ email: c.get("access").email }));

  app.post("/api/ops/people/plan", async (c) => {
    const plans = kaipuPlansClient(c.env);
    if (!plans) return notLinked(c);
    const body = await jsonObject(c);
    const id = body?.id;
    const months = body?.months;
    const expectedUpdatedAt = body?.expectedUpdatedAt;
    if (!isPersonId(id) || !isMonths(months) || !isNullableTimestamp(expectedUpdatedAt)) {
      return invalid(c);
    }
    let note: string | undefined;
    if (body && Object.hasOwn(body, "note") && body.note !== undefined) {
      if (typeof body.note !== "string" || body.note.length > 200) return invalid(c);
      const trimmed = body.note.trim();
      if (trimmed.length > 0) note = trimmed;
    }
    try {
      const result = await plans.grantPlan({
        id,
        months,
        ...(note === undefined ? {} : { note }),
        expectedUpdatedAt,
      });
      return c.json({ result });
    } catch (error) {
      return apiFailed(c, error);
    }
  });

  app.post("/api/ops/people/plan/remove", async (c) => {
    const plans = kaipuPlansClient(c.env);
    if (!plans) return notLinked(c);
    const body = await jsonObject(c);
    const id = body?.id;
    const expectedUpdatedAt = body?.expectedUpdatedAt;
    if (!isPersonId(id) || !isTimestamp(expectedUpdatedAt)) return invalid(c);
    try {
      const result = await plans.revokePlan({ id, expectedUpdatedAt });
      return c.json({ result });
    } catch (error) {
      return apiFailed(c, error);
    }
  });

  app.get("/api/ops/people/plan-history", async (c) => {
    const plans = kaipuPlansClient(c.env);
    if (!plans) return notLinked(c);
    const id = c.req.query("id");
    if (!isPersonId(id)) return invalid(c);
    try {
      return c.json(await plans.planHistory(id));
    } catch (error) {
      return apiFailed(c, error);
    }
  });
}
