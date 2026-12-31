// Which paths are Kaipu Cloud's: apps/documentation/src/content/docs/features/authentication-hardening.md.
import handler, { createServerEntry } from "@tanstack/react-start/server-entry";
import { cloudProxy } from "@/lib/cloud-proxy";

const API_PATHS = ["/api/auth", "/api/v1"];

const APP_PATHS = ["/auth", "/videos", "/account", "/app-assets"];

const DISCOVERY_PATH = "/.well-known/kaipu.json";

const MOVED = new Map([
  ["/dashboard", "/videos"],
  ["/dashboard/recordings", "/videos"],
  ["/recordings", "/videos"],
  ["/dashboard/profile", "/account"],
  ["/dashboard/settings", "/account/storage"],
]);

const under = (pathname: string, paths: readonly string[]) =>
  paths.some((path) => pathname === path || pathname.startsWith(`${path}/`));

export default createServerEntry({
  async fetch(request, options) {
    const { pathname } = new URL(request.url);
    if (under(pathname, API_PATHS)) {
      const response = await cloudProxy(request);
      response.headers.set("cache-control", "private, no-store");
      return response;
    }

    if (request.method === "GET" || request.method === "HEAD") {
      if (under(pathname, APP_PATHS) || pathname === DISCOVERY_PATH) return cloudProxy(request);
      const to = MOVED.get(pathname.replace(/\/+$/, ""));
      if (to) return new Response(null, { status: 302, headers: { location: to } });
    }

    return handler.fetch(request, options);
  },
});
