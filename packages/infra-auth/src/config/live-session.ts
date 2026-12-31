import type { BetterAuthPlugin } from "better-auth";

/**
 * Endpoints that can give lasting access to an account, or reveal its other sessions. They must see the session row in the
 * database: the cookie cache would accept a revoked session for up to 10 minutes, long enough to
 * link a Google account or mint a new desktop session with it.
 */
const LIVE_SESSION_PATHS = [
  "/electron/transfer-user",
  "/link-social",
  "/unlink-account",
  "/update-user",
  // Returns the token of every other session.
  "/list-sessions",
];

/**
 * Removes the cache cookie from requests to those endpoints, before anything reads it.
 *
 * It has to happen on the raw request. The `disableCookieCache` query flag is dropped by
 * endpoints that validate their own query, and a before-hook sees the headers as they were
 * before `bearer()` turned the token into a cookie.
 */
export const liveSession = (): BetterAuthPlugin => ({
  id: "live-session",
  onRequest: async (request, context) => {
    const path = new URL(request.url).pathname.replace(/\/+$/, "");
    if (!LIVE_SESSION_PATHS.some((live) => path.endsWith(live))) return;

    const cookie = request.headers.get("cookie");
    if (!cookie) return;

    // A large cache is split into `<name>.0`, `<name>.1`, …
    const cached = context.authCookies.sessionData.name;
    const kept = cookie
      .split(";")
      .map((part) => part.trim())
      .filter((part) => {
        const name = part.split("=")[0] ?? "";
        return name !== cached && !name.startsWith(`${cached}.`);
      });

    const headers = new Headers(request.headers);
    headers.set("cookie", kept.join("; "));
    return { request: new Request(request, { headers }) };
  },
});
