import { Hono } from "hono";
import { isAccessConfigured, verifyAccessJwt } from "./access";
import type { AccessClaims } from "./access";
import { isAuthConfigured, makeAuth } from "./auth";
import { answerFlagDecisions } from "./flag-decisions";
import type { KaipuUsersEnv } from "./kaipu-people";
import { registerOpsApi } from "./ops-api";
import { opsApiSecret } from "./ops-secret";

export type Env = KaipuUsersEnv & {
  DB: D1Database;
  ASSETS: Fetcher;
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL: string;
  ACCESS_TEAM_DOMAIN: string;
  ACCESS_AUD: string;
  ACCESS_JWKS_JSON?: string;
  OPERATOR_EMAILS: string;
};

type AppEnv = { Bindings: Env; Variables: { access: AccessClaims } };

const SECURITY_HEADERS = {
  "Content-Security-Policy": "frame-ancestors 'none'",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
} as const;

const app = new Hono<AppEnv>();

/** The one path the API calls. */
const FLAG_DECISIONS_PATH = "/internal/flag-decisions";

function isPublic(method: string, path: string): boolean {
  return path === "/healthz" && method === "GET";
}

app.use("*", async (c, next) => {
  await next();
  const headers = new Headers(c.res.headers);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) headers.set(name, value);
  if (c.req.path.startsWith("/api/")) headers.set("Cache-Control", "no-store");
  c.res = new Response(c.res.body, { status: c.res.status, statusText: c.res.statusText, headers });
});

// Ahead of the Access guard: this one request is checked against the shared secret instead.
app.use("*", async (c, next) => {
  // The raw method and pathname: Hono routes HEAD as GET and decodes parts of its own path.
  if (c.req.method === "GET" && new URL(c.req.url).pathname === FLAG_DECISIONS_PATH) {
    const secret = opsApiSecret(c.env);
    if (secret) return answerFlagDecisions(c.req.raw, c.env.DB, secret);
  }
  return next();
});

app.use("*", async (c, next) => {
  if (!isPublic(c.req.method, c.req.path)) {
    if (!isAccessConfigured(c.env)) {
      return c.json({ error: "access_not_configured", message: "Access is not configured" }, 503);
    }
    // Guard on static assets too: see features/ops-panel.md.
    const claims = await verifyAccessJwt(c.env, c.req.raw);
    if (!claims) return c.json({ error: "access_jwt_required" }, 401);
    c.set("access", claims);
  }
  return next();
});

app.get("/healthz", (c) => c.json({ ok: true }));

app.on(["GET", "POST"], "/api/auth/*", async (c) => {
  if (!isAuthConfigured(c.env)) {
    return c.json(
      {
        error: "not_configured",
        message: "BETTER_AUTH_SECRET is missing or shorter than 32 characters",
      },
      503,
    );
  }
  try {
    return await makeAuth(c.env).handler(c.req.raw);
  } catch (error) {
    console.error("ops: auth request failed", error instanceof Error ? error.name : "error");
    return c.json({ error: "auth_unavailable", message: "The auth service is unavailable" }, 503);
  }
});

registerOpsApi(app);

app.all("/api/*", (c) => c.json({ error: "not_found" }, 404));
app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

export default app;
