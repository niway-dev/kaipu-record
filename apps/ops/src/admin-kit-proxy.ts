/** Same-origin proxy to Admin Kit's admin routes in Kaipu Cloud (`apps/cloud`). */
import type { App } from "./ops-api";
import { requireOperator, sameOrigin } from "./ops-api";
import { bareOrigin } from "./kaipu-people";
import { opsApiSecret } from "./ops-secret";

/** The `features` admin routes mounted by `apps/cloud/convex/http.ts`. */
const ALLOWED_ROUTES: ReadonlyMap<string, "GET" | "POST"> = new Map([
  ["/api/admin-kit/features/config", "GET"],
  ["/api/admin-kit/features/list", "GET"],
  ["/api/admin-kit/features/stats", "GET"],
  ["/api/admin-kit/features/grants", "GET"],
  ["/api/admin-kit/features/people", "GET"],
  ["/api/admin-kit/features/set-state", "POST"],
  ["/api/admin-kit/features/grant", "POST"],
  ["/api/admin-kit/features/revoke", "POST"],
]);

const TIMEOUT_MS = 5_000;

export function registerAdminKitProxy(app: App) {
  app.use("/api/admin-kit/*", requireOperator);
  app.use("/api/admin-kit/*", sameOrigin);

  app.all("/api/admin-kit/*", async (c) => {
    // Raw method and pathname: Hono's router can normalise or decode parts of its own path.
    const method = c.req.method;
    const url = new URL(c.req.url);
    const pathname = url.pathname;

    const allowed = ALLOWED_ROUTES.get(pathname);
    if (!allowed) return c.json({ error: "not_found" }, 404);
    if (method !== allowed) {
      return c.json({ error: "method_not_allowed" }, 405, { allow: allowed });
    }

    const address = c.env.KAIPU_API_URL?.trim();
    const origin = address ? bareOrigin(address) : null;
    const secret = opsApiSecret(c.env);
    if (!address || !origin || !secret) {
      if (address && !origin) {
        console.error(
          "ops: KAIPU_API_URL must be a bare https origin, so Admin Kit is unavailable",
        );
      }
      return c.json({ error: "api_not_linked" }, 503);
    }

    const headers = new Headers();
    headers.set("authorization", `Bearer ${secret}`);
    const accept = c.req.header("accept");
    if (accept) headers.set("accept", accept);
    const contentType = c.req.header("content-type");
    if (contentType) headers.set("content-type", contentType);
    const body = method === "POST" ? await c.req.arrayBuffer() : undefined;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    let response: Response;
    try {
      response = await fetch(`${origin}${pathname}${url.search}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body }),
        // The bearer secret goes to this address and no other one.
        redirect: "manual",
        signal: controller.signal,
      });
    } catch (error) {
      console.error("ops: admin-kit proxy failed", error instanceof Error ? error.name : "error");
      return c.json({ error: "api_failed" }, 502);
    } finally {
      clearTimeout(timer);
    }

    if (
      response.status === 0 ||
      response.status === 401 ||
      response.status === 403 ||
      (response.status >= 300 && response.status < 400)
    ) {
      console.error(`ops: admin-kit proxy upstream answered ${response.status}`);
      return c.json({ error: "api_failed" }, 502);
    }

    const responseHeaders = new Headers(response.headers);
    responseHeaders.delete("set-cookie");
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaders,
    });
  });
}
