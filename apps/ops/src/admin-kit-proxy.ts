/** See features/ops-panel.md. */
import type { App } from "./ops-api";
import { sameOrigin } from "./ops-api";
import { bareOrigin } from "./kaipu-people";
import { opsApiSecret } from "./ops-secret";

const ALLOWED_ROUTES: ReadonlyMap<string, "GET" | "POST"> = new Map([
  ["/api/admin-kit/features/config", "GET"],
  ["/api/admin-kit/features/list", "GET"],
  ["/api/admin-kit/features/stats", "GET"],
  ["/api/admin-kit/features/grants", "GET"],
  ["/api/admin-kit/features/people", "GET"],
  ["/api/admin-kit/features/set-state", "POST"],
  ["/api/admin-kit/features/grant", "POST"],
  ["/api/admin-kit/features/revoke", "POST"],
  ["/api/admin-kit/people/config", "GET"],
  ["/api/admin-kit/people/list", "GET"],
  ["/api/admin-kit/people/profile", "GET"],
  ["/api/admin-kit/people/invitations", "GET"],
  ["/api/admin-kit/people/sessions", "GET"],
  ["/api/admin-kit/people/set-status", "POST"],
  ["/api/admin-kit/people/invitations/create", "POST"],
  ["/api/admin-kit/people/invitations/revoke", "POST"],
  ["/api/admin-kit/people/sessions/revoke", "POST"],
  ["/api/admin-kit/people/sessions/revoke-all", "POST"],
]);

const TIMEOUT_MS = 5_000;

export function registerAdminKitProxy(app: App) {
  app.use("/api/admin-kit/*", sameOrigin);

  app.all("/api/admin-kit/*", async (c) => {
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
    let responseBody: ArrayBuffer;
    try {
      response = await fetch(`${origin}${pathname}${url.search}`, {
        method,
        headers,
        ...(body === undefined ? {} : { body }),
        redirect: "manual",
        signal: controller.signal,
      });
      if (
        response.status === 0 ||
        response.status === 401 ||
        response.status === 403 ||
        (response.status >= 300 && response.status < 400)
      ) {
        void response.body?.cancel();
        console.error(`ops: admin-kit proxy upstream answered ${response.status}`);
        return c.json({ error: "api_failed" }, 502);
      }
      responseBody = await response.arrayBuffer();
    } catch (error) {
      console.error("ops: admin-kit proxy failed", error instanceof Error ? error.name : "error");
      return c.json({ error: "api_failed" }, 502);
    } finally {
      clearTimeout(timer);
    }

    const responseHeaders = new Headers(response.headers);
    responseHeaders.delete("set-cookie");
    return new Response(responseBody, {
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaders,
    });
  });
}
