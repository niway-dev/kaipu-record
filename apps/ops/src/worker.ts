import { Hono } from "hono";
import { isAccessConfigured, verifyAccessJwt } from "./access";
import type { AccessClaims } from "./access";
import { registerAdminKitProxy } from "./admin-kit-proxy";
import type { KaipuUsersEnv } from "./kaipu-people";
import { registerOpsApi, requireOperator } from "./ops-api";

export type Env = KaipuUsersEnv & {
  ASSETS: Fetcher;
  OPS_ORIGIN: string;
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

app.use("*", async (c, next) => {
  if (!isPublic(c.req.method, c.req.path)) {
    if (!isAccessConfigured(c.env)) {
      return c.json({ error: "access_not_configured", message: "Access is not configured" }, 503);
    }
    // Static assets only require a valid JWT: signed-in non-operators still get the panel HTML,
    // which shows the styled refusal page and its sign-out link. See features/ops-panel.md.
    const claims = await verifyAccessJwt(c.env, c.req.raw);
    if (!claims) return c.json({ error: "access_jwt_required" }, 401);
    c.set("access", claims);
  }
  return next();
});

app.get("/healthz", (c) => c.json({ ok: true }));

// Every API route, Admin Kit proxy included, requires an operator email.
app.use("/api/*", requireOperator);

registerOpsApi(app);
registerAdminKitProxy(app);

app.all("/api/*", (c) => c.json({ error: "not_found" }, 404));
app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

export default app;
