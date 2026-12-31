/**
 * The Worker's entry. Everything about an account is Kaipu Cloud's: its pages, API and discovery
 * document are passed to the Convex deployment, so a browser and the desktop app only ever see
 * this website's address. The marketing and legal pages are TanStack Start's.
 *
 * `/ops/*` is never passed.
 */
import handler, { createServerEntry } from "@tanstack/react-start/server-entry";
import { cloudProxy } from "@/lib/cloud-proxy";

/** Passed with any method. */
const API_PATHS = ["/api/auth", "/api/v1"];

/** The Kaipu Cloud app's pages and files. Passed for GET and HEAD. */
const APP_PATHS = ["/auth", "/videos", "/account", "/app-assets"];

const DISCOVERY_PATH = "/.well-known/kaipu.json";

/** Where the account pages this website had now live. */
const MOVED = new Map([
  ["/dashboard", "/videos"],
  ["/dashboard/recordings", "/videos"],
  ["/recordings", "/videos"],
  ["/dashboard/profile", "/account"],
  ["/dashboard/settings", "/account/storage"],
]);

/** Whole segments: `/videos` covers `/videos/abc`, not `/videosX`. */
const under = (pathname: string, paths: readonly string[]) =>
  paths.some((path) => pathname === path || pathname.startsWith(`${path}/`));

export default createServerEntry({
  async fetch(request, options) {
    const { pathname } = new URL(request.url);
    if (under(pathname, API_PATHS)) return cloudProxy(request);

    if (request.method === "GET" || request.method === "HEAD") {
      if (under(pathname, APP_PATHS) || pathname === DISCOVERY_PATH) return cloudProxy(request);
      const to = MOVED.get(pathname.replace(/\/+$/, ""));
      if (to) return new Response(null, { status: 302, headers: { location: to } });
    }

    return handler.fetch(request, options);
  },
});
