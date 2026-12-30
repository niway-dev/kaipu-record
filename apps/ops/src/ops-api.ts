import type { Context, Hono, MiddlewareHandler } from "hono";
import { isOperatorEmail } from "./access";
import type { AccessClaims } from "./access";
import { isAuthConfigured, makeAuth } from "./auth";
import { KaipuApiError, kaipuUsersClient } from "./kaipu-people";
import type { Env } from "./worker";

type AppEnv = { Bindings: Env; Variables: { access: AccessClaims } };
type App = Hono<AppEnv>;

const MAX_INVITES = 50;

const sameEmail = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Access is already verified globally; this is the inner proof, like admin-kit's `all` policy. */
const requireOperator: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!isAuthConfigured(c.env)) {
    return c.json(
      {
        error: "not_configured",
        message: "BETTER_AUTH_SECRET is missing or shorter than 32 characters",
      },
      503,
    );
  }
  let email: string;
  try {
    const session = await makeAuth(c.env).api.getSession({ headers: c.req.raw.headers });
    if (!session) return c.json({ error: "session_required" }, 401);
    email = session.user.email;
  } catch (error) {
    console.error("ops: auth request failed", error instanceof Error ? error.name : "error");
    return c.json({ error: "auth_unavailable", message: "The auth service is unavailable" }, 503);
  }
  if (!isOperatorEmail(c.env, email) || !sameEmail(email, c.get("access").email)) {
    return c.json({ error: "forbidden" }, 403);
  }
  return next();
};

/** A cookie write must come from an origin we serve, like Better Auth's own check. */
const sameOrigin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const method = c.req.method;
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return next();
  const origin = c.req.header("origin");
  const allowed = new Set([new URL(c.req.url).origin]);
  try {
    allowed.add(new URL(c.env.BETTER_AUTH_URL).origin);
  } catch {
    // An unusable BETTER_AUTH_URL leaves only the request's own origin.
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
  const route = error instanceof KaipuApiError ? error.route : "unknown";
  const status = error instanceof KaipuApiError ? error.status : 0;
  if (!(error instanceof KaipuApiError)) {
    console.error("ops: API request failed", error instanceof Error ? error.name : "error");
  }
  return c.json({ error: "api_failed", route, status }, 502);
}

const notLinked = (c: Context<AppEnv>) => c.json({ error: "api_not_linked" }, 503);

export function registerOpsApi(app: App) {
  app.use("/api/ops/*", requireOperator);
  app.use("/api/ops/*", sameOrigin);

  app.get("/api/ops/invites", async (c) => {
    const users = kaipuUsersClient(c.env);
    if (!users) return notLinked(c);
    try {
      return c.json(await users.listInvites());
    } catch (error) {
      return apiFailed(c, error);
    }
  });

  app.post("/api/ops/invites", async (c) => {
    const users = kaipuUsersClient(c.env);
    if (!users) return notLinked(c);
    const body = await jsonObject(c);
    const emails = body?.emails;
    if (!Array.isArray(emails) || emails.length < 1 || emails.length > MAX_INVITES) {
      return invalid(c);
    }
    if (
      !emails.every(
        (email): email is string =>
          typeof email === "string" && email.trim().length > 0 && email.length <= 320,
      )
    ) {
      return invalid(c);
    }
    try {
      return c.json(await users.addInvites(emails));
    } catch (error) {
      return apiFailed(c, error);
    }
  });

  app.post("/api/ops/invites/cancel", async (c) => {
    const users = kaipuUsersClient(c.env);
    if (!users) return notLinked(c);
    const body = await jsonObject(c);
    const email = body?.email;
    if (typeof email !== "string" || email.trim().length === 0 || email.length > 320) {
      return invalid(c);
    }
    try {
      return c.json(await users.cancelInvite(email));
    } catch (error) {
      return apiFailed(c, error);
    }
  });

  app.get("/api/ops/people", async (c) => {
    const users = kaipuUsersClient(c.env);
    if (!users) return notLinked(c);
    const query = c.req.query("query");
    const cursor = c.req.query("cursor");
    if (query !== undefined && query.length > 320) return invalid(c);
    if (cursor !== undefined && (cursor.length === 0 || cursor.length > 2048)) return invalid(c);
    const args: { query?: string; cursor?: string } = {};
    if (query !== undefined && query.trim().length > 0) args.query = query.trim();
    if (cursor !== undefined) args.cursor = cursor;
    try {
      return c.json(await users.listPeople(args));
    } catch (error) {
      return apiFailed(c, error);
    }
  });

  app.post("/api/ops/people/block", async (c) => {
    const users = kaipuUsersClient(c.env);
    if (!users) return notLinked(c);
    const body = await jsonObject(c);
    const id = body?.id;
    if (typeof id !== "string" || id.trim().length === 0 || id.length > 128) return invalid(c);
    try {
      return c.json(await users.blockPerson(id));
    } catch (error) {
      return apiFailed(c, error);
    }
  });

  app.post("/api/ops/people/unblock", async (c) => {
    const users = kaipuUsersClient(c.env);
    if (!users) return notLinked(c);
    const body = await jsonObject(c);
    const id = body?.id;
    if (typeof id !== "string" || id.trim().length === 0 || id.length > 128) return invalid(c);
    try {
      return c.json(await users.unblockPerson(id));
    } catch (error) {
      return apiFailed(c, error);
    }
  });
}
