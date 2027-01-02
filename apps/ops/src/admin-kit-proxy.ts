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
  ["/api/admin-kit/people/tags", "GET"],
  ["/api/admin-kit/people/tags/create", "POST"],
  ["/api/admin-kit/people/tags/rename", "POST"],
  ["/api/admin-kit/people/tags/delete", "POST"],
  ["/api/admin-kit/people/tags/assign", "POST"],
  ["/api/admin-kit/people/tags/unassign", "POST"],
  ["/api/admin-kit/people/segments", "GET"],
  ["/api/admin-kit/people/segments/targets", "GET"],
  ["/api/admin-kit/people/segments/create", "POST"],
  ["/api/admin-kit/people/segments/update", "POST"],
  ["/api/admin-kit/people/segments/delete", "POST"],
  ["/api/admin-kit/people/notes", "GET"],
  ["/api/admin-kit/people/notes/create", "POST"],
  ["/api/admin-kit/people/notes/update", "POST"],
  ["/api/admin-kit/people/notes/delete", "POST"],
  ["/api/admin-kit/people/account", "GET"],
  ["/api/admin-kit/people/export", "POST"],
  ["/api/admin-kit/people/export/download", "POST"],
  ["/api/admin-kit/people/deletions", "GET"],
  ["/api/admin-kit/people/delete", "POST"],
]);

const DELETE_ROUTE = "/api/admin-kit/people/delete";
const TIMEOUT_MS = 5_000;
/** A deletion is a chain of steps in one request. */
const DELETE_TIMEOUT_MS = 30_000;
/** How old the operator's sign-in may be to delete an account. */
const FRESH_SIGN_IN_SECONDS = 10 * 60;

/** 403s about the request. Any other one is about our secret, and the panel cannot act on it. */
const REFUSALS = new Set([
  "CANNOT_DELETE_SELF",
  "CONFIRMATION_REQUIRED",
  "DOWNLOAD_EXPIRED",
  "NOT_NOTE_AUTHOR",
  "PROTECTED_ACCOUNT",
]);

async function isRefusal(response: Response): Promise<boolean> {
  const body = (await response.json().catch(() => null)) as { code?: unknown } | null;
  return typeof body?.code === "string" && REFUSALS.has(body.code);
}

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

    const signedInAt = c.get("access").iat ?? 0;
    if (pathname === DELETE_ROUTE && Date.now() / 1000 - signedInAt > FRESH_SIGN_IN_SECONDS) {
      return c.json(
        {
          code: "CONFIRMATION_REQUIRED",
          message: "To delete an account, sign out, sign in again and retry within 10 minutes.",
        },
        403,
      );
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
    const timer = setTimeout(
      () => controller.abort(),
      pathname === DELETE_ROUTE ? DELETE_TIMEOUT_MS : TIMEOUT_MS,
    );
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
        (response.status === 403 && !(await isRefusal(response.clone()))) ||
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
