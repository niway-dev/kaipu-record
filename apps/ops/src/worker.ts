import { Hono } from "hono";
import { isAccessConfigured, verifyAccessJwt } from "./access";
import type { AccessClaims } from "./access";
import { isAuthConfigured, makeAuth } from "./auth";

export type Env = {
  DB: D1Database;
  ASSETS: Fetcher;
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL: string;
  ACCESS_TEAM_DOMAIN: string;
  ACCESS_AUD: string;
  /** Tests only. Never set in production. */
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

/** Deny by default: anything but GET /healthz needs a valid Access JWT. */
function isPublic(method: string, path: string): boolean {
  return path === "/healthz" && method === "GET";
}

// Security headers on every answer; API answers never cache, including refusals.
app.use("*", async (c, next) => {
  await next();
  const headers = new Headers(c.res.headers);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) headers.set(name, value);
  if (c.req.path.startsWith("/api/")) headers.set("Cache-Control", "no-store");
  c.res = new Response(c.res.body, { status: c.res.status, statusText: c.res.statusText, headers });
});

// The Worker verifies the Access JWT itself on every non-public request, including static
// assets, so a request that skips Access at the edge still gets nothing.
app.use("*", async (c, next) => {
  if (!isPublic(c.req.method, c.req.path)) {
    if (!isAccessConfigured(c.env)) {
      return c.json({ error: "access_not_configured", message: "Access is not configured" }, 503);
    }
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

// Unknown API paths stay 404 (a valid JWT must not turn them into the SPA shell); everything else
// is the panel's static files.
app.all("/api/*", (c) => c.json({ error: "not_found" }, 404));
app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

export default app;
