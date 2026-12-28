import { createProxyHandler } from "@kaipu/infra-cloudflare";

// In production the API_SERVICE binding routes this host; only the path matters.
export const API_URL = "http://localhost:3000";

// Exact paths only: no sign-up, public feature reads, labs or opt-in on this host.
export const ALLOWED_PATHS = new Set([
  "/api/auth/sign-in/email",
  "/api/auth/sign-out",
  "/api/auth/get-session",
  "/api/auth/features/config",
  "/api/auth/features/list",
  "/api/auth/features/stats",
  "/api/auth/features/set-state",
  "/api/auth/features/grant",
  "/api/auth/features/revoke",
  "/api/auth/features/grants",
]);

export function createOpsProxy(fetchFn: (request: Request) => Promise<Response>) {
  const forward = createProxyHandler({
    backendUrl: API_URL,
    fetchFn,
    forwardedHeaders: true,
    logPrefix: "ops-proxy",
  });
  return async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname;
    if (!ALLOWED_PATHS.has(path)) {
      return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
    }
    const response = await forward(request);
    response.headers.set("Cache-Control", "no-store");
    return response;
  };
}
