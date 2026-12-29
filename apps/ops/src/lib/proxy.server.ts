import { createProxyHandler } from "@kaipu/infra-cloudflare";

// In production the API_SERVICE binding routes this host; only the path matters.
export const API_URL = "http://localhost:3000";

// Exact method-and-path allowlist: only these routes reach the API.
export const ALLOWED_ROUTES = new Map([
  ["/api/auth/sign-in/email", "POST"],
  ["/api/auth/sign-out", "POST"],
  ["/api/auth/get-session", "GET"],
  ["/api/auth/features/config", "GET"],
  ["/api/auth/features/list", "GET"],
  ["/api/auth/features/stats", "GET"],
  ["/api/auth/features/set-state", "POST"],
  ["/api/auth/features/grant", "POST"],
  ["/api/auth/features/revoke", "POST"],
  ["/api/auth/features/grants", "GET"],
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
    if (ALLOWED_ROUTES.get(path) !== request.method) {
      return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
    }
    const response = await forward(request);
    response.headers.set("Cache-Control", "no-store");
    return response;
  };
}
