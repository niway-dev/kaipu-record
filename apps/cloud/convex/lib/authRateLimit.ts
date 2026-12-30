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
 * choose. A self-hosted backend must sit behind a proxy that does the same.
 */
import { sha256Hex } from "./hash";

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

/**
 * The last `x-forwarded-for` hop, the one the platform's proxy wrote. Without the header every
 * such request shares one bucket, which fails closed.
 */
export function clientAddress(headers: Headers): string {
  return (headers.get("x-forwarded-for") ?? "").split(",").at(-1)?.trim() || "unknown";
}

/**
 * Every route without its own limit shares one window. `path` comes from the caller, so a window
 * per path would let made-up paths dodge the limit and write a row each.
 */
export async function rateLimitKey(headers: Headers, path: string): Promise<string> {
  const route = Object.hasOwn(AUTH_RATE_LIMITS, path) ? path : "*";
  return `${route}|${await sha256Hex(clientAddress(headers))}`;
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
