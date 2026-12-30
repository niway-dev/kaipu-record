/**
 * Rate limits for the auth routes. Better Auth's own limiter keeps counters in memory, and a
 * Convex function has none to keep, so the counters live in the `rateLimits` table.
 *
 * A window belongs to one caller address and one route, as in `apps/server-hono`; routes without
 * their own limit share one window. Nothing is
 * counted by email or account: that would let anyone lock a known address out of sign-in and
 * password reset.
 *
 * The address comes from `x-forwarded-for`, which Convex's edge sets and does not let a client
 * choose. A self-hosted backend must sit behind a proxy that does the same. A proxy that calls the
 * deployment from its own address, as the website's Worker does, sends the visitor's in a header of
 * its own with `WEB_PROXY_SECRET`; without the matching secret that header is ignored.
 */
import { CLIENT_ADDRESS_HEADER, PROXY_SECRET_HEADER } from "@kaipu/domain/constants";
import { z } from "zod";

import { getWebProxySecret } from "./env";
import { sha256Hex, timingSafeEqualText } from "./hash";

export interface RateLimit {
  windowMs: number;
  max: number;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export const DEFAULT_RATE_LIMIT: RateLimit = { windowMs: 10_000, max: 100 };

/** Paths are relative to `/api/auth`. `null`: no limit (every page load reads the session). */
export const AUTH_RATE_LIMITS: Readonly<Record<string, RateLimit | null>> = {
  "/sign-in/email": { windowMs: MINUTE, max: 5 },
  "/sign-up/email": { windowMs: HOUR, max: 10 },
  "/request-password-reset": { windowMs: HOUR, max: 5 },
  "/send-verification-email": { windowMs: HOUR, max: 5 },
  "/reset-password": { windowMs: 15 * MINUTE, max: 10 },
  "/electron/token": { windowMs: MINUTE, max: 10 },
  "/electron/transfer-user": { windowMs: MINUTE, max: 10 },
  "/get-session": null,
};

/** `//sign-in//email/` and `/sign-in/email` are one route. */
export function authPath(url: string): string {
  const path = new URL(url).pathname.replace(/\/{2,}/g, "/").replace(/\/+$/, "");
  return path.replace(/^\/api\/auth(?=\/|$)/, "") || "/";
}

export function limitFor(path: string): RateLimit | null {
  return Object.hasOwn(AUTH_RATE_LIMITS, path)
    ? (AUTH_RATE_LIMITS[path] ?? null)
    : DEFAULT_RATE_LIMIT;
}

const ipAddress = z.union([z.ipv4(), z.ipv6()]);
let warnedWrongProxySecret = false;

/** The visitor's address as our own proxy reports it, or null when there is none to believe. */
async function proxiedAddress(headers: Headers): Promise<string | null> {
  const sent = headers.get(PROXY_SECRET_HEADER);
  if (!sent) return null;
  const secret = getWebProxySecret();
  if (secret === null || !(await timingSafeEqualText(sent, secret))) {
    // Once, and no values: it means the proxy and this server drifted apart.
    if (!warnedWrongProxySecret) {
      warnedWrongProxySecret = true;
      console.warn(
        "A proxy sent a secret that is not this server's WEB_PROXY_SECRET, so its visitor address is ignored",
      );
    }
    return null;
  }
  const address = ipAddress.safeParse(headers.get(CLIENT_ADDRESS_HEADER)?.trim());
  return address.success ? address.data : null;
}

/**
 * The address our proxy vouches for, else the last `x-forwarded-for` hop, the one the platform's
 * proxy wrote. Without the header every such request shares one bucket, which fails closed.
 */
export async function clientAddress(headers: Headers): Promise<string> {
  const proxied = await proxiedAddress(headers);
  if (proxied !== null) return proxied;
  return (headers.get("x-forwarded-for") ?? "").split(",").at(-1)?.trim() || "unknown";
}

/**
 * The headers Better Auth is given. It records `x-forwarded-for` as a session's address, so behind
 * our proxy that header has to name the visitor. The proxy's own two headers stop here.
 */
export async function withVisitorAddress(headers: Headers): Promise<Headers> {
  if (!headers.has(PROXY_SECRET_HEADER) && !headers.has(CLIENT_ADDRESS_HEADER)) return headers;
  const proxied = await proxiedAddress(headers);
  const clean = new Headers(headers);
  if (proxied !== null) clean.set("x-forwarded-for", proxied);
  clean.delete(PROXY_SECRET_HEADER);
  clean.delete(CLIENT_ADDRESS_HEADER);
  return clean;
}

/**
 * Every route without its own limit shares one window. `path` comes from the caller, so a window
 * per path would let made-up paths dodge the limit and write a row each.
 */
export async function rateLimitKey(headers: Headers, path: string): Promise<string> {
  const route = Object.hasOwn(AUTH_RATE_LIMITS, path) ? path : "*";
  return `${route}|${await sha256Hex(await clientAddress(headers))}`;
}

export function tooManyRequests(retryAfterMs: number): Response {
  const seconds = String(Math.max(1, Math.ceil(retryAfterMs / 1000)));
  return new Response(
    JSON.stringify({ code: "RATE_LIMITED", message: "Too many requests. Please try again later." }),
    {
      status: 429,
      headers: {
        "content-type": "application/json",
        "cache-control": "no-store",
        "retry-after": seconds,
        // The header Better Auth's own limiter sends, so existing clients keep reading it.
        "x-retry-after": seconds,
      },
    },
  );
}
