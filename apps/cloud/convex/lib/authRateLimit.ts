/**
 * Rate limits for the auth routes. Better Auth's own limiter keeps counters in memory, and a
 * Convex function has none to keep, so the counters live in the `rateLimits` table.
 *
 * The caller's address comes from `x-forwarded-for`, which Convex's edge sets and does not let a
 * client choose. A self-hosted backend must sit behind a proxy that does the same. Because an
 * attacker can still rotate addresses, the routes that name an account are limited by it too.
 */
import { sha256Hex } from "./hash";

export interface RateLimit {
  windowMs: number;
  max: number;
  /** Also count by the `email` in the body, so rotating addresses does not reset the limit. */
  byEmail?: boolean;
  /** Also count by the signed-in user. */
  byAccount?: boolean;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export const DEFAULT_RATE_LIMIT: RateLimit = { windowMs: 10_000, max: 100 };

/** Paths are relative to `/api/auth`. `null`: no limit (every page load reads the session). */
export const AUTH_RATE_LIMITS: Readonly<Record<string, RateLimit | null>> = {
  "/sign-in/email": { windowMs: MINUTE, max: 5, byEmail: true },
  "/sign-up/email": { windowMs: HOUR, max: 10, byEmail: true },
  "/request-password-reset": { windowMs: HOUR, max: 5, byEmail: true },
  "/send-verification-email": { windowMs: HOUR, max: 5, byEmail: true },
  "/reset-password": { windowMs: 15 * MINUTE, max: 10 },
  "/electron/token": { windowMs: MINUTE, max: 10 },
  "/electron/transfer-user": { windowMs: MINUTE, max: 10, byAccount: true },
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

/** The `email` of a JSON or form body, or null. Reads a clone: the handler still needs the body. */
async function bodyEmail(request: Request): Promise<string | null> {
  if (request.method !== "POST") return null;
  const text = await request.clone().text();
  let email: unknown;
  try {
    email = (JSON.parse(text) as { email?: unknown } | null)?.email;
  } catch {
    email = new URLSearchParams(text).get("email");
  }
  return typeof email === "string" && email.trim() !== "" ? email.trim().toLowerCase() : null;
}

/** The buckets one request counts against. `path` is bounded: it comes from the caller. */
export async function rateLimitKeys(
  request: Request,
  path: string,
  limit: RateLimit,
  accountId: () => Promise<string | null>,
): Promise<string[]> {
  const route = path.slice(0, 64);
  const keys = [`${route}|ip|${await sha256Hex(clientAddress(request.headers))}`];
  if (limit.byEmail) {
    const email = await bodyEmail(request);
    if (email) keys.push(`${route}|email|${await sha256Hex(email)}`);
  }
  if (limit.byAccount) {
    const id = await accountId();
    if (id) keys.push(`${route}|account|${await sha256Hex(id)}`);
  }
  return keys;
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
