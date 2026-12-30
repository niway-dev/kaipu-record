import { describe, expect, it, vi } from "vitest";

import { internal } from "../convex/_generated/api";
import {
  AUTH_RATE_LIMITS,
  authPath,
  clientAddress,
  DEFAULT_RATE_LIMIT,
  rateLimitKey,
  limitFor,
} from "../convex/lib/authRateLimit";
import {
  authRows,
  browser,
  deployment,
  PASSWORD,
  signUp,
  setupTestDeployment,
  type CallOptions,
  type Deployment,
} from "./helpers";

setupTestDeployment();

/** A change to these numbers is a decision, not a refactor. */
const LIMITS = [
  ["/sign-in/email", 5, 60],
  ["/sign-up/email", 10, 3600],
  ["/request-password-reset", 5, 3600],
  ["/send-verification-email", 5, 3600],
  ["/reset-password", 10, 900],
  ["/electron/token", 10, 60],
  ["/electron/transfer-user", 10, 60],
] as const;

/** Statuses of `count` identical calls. The limiter runs before the handler reads the body. */
async function statuses(
  t: Deployment,
  path: string,
  count: number,
  options: CallOptions = {},
  ip = "203.0.113.10",
) {
  const client = browser(t, ip);
  const result: number[] = [];
  for (let i = 0; i < count; i++) {
    result.push((await client.call(path, { body: {}, ...options })).status);
  }
  return result;
}

describe("rate limits", () => {
  it("limits each route by these numbers", () => {
    for (const [path, max, seconds] of LIMITS) {
      expect(limitFor(path), path).toMatchObject({ max, windowMs: seconds * 1000 });
    }
    expect(DEFAULT_RATE_LIMIT).toEqual({ max: 100, windowMs: 10_000 });
    expect(limitFor("/anything-else")).toBe(DEFAULT_RATE_LIMIT);
    expect(limitFor("/get-session")).toBeNull();
    expect(Object.keys(AUTH_RATE_LIMITS)).toHaveLength(LIMITS.length + 1);
  });

  it.each(LIMITS)("%s answers 429 after %i calls, for %i seconds", async (path, max, seconds) => {
    const t = deployment();
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-19T12:00:00Z") });

    expect(await statuses(t, path, max)).not.toContain(429);
    const refused = await browser(t).call(path, { body: {} });
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe(String(seconds));
    expect(refused.headers.get("x-retry-after")).toBe(String(seconds));

    expect(await statuses(t, path, 1, {}, "203.0.113.11")).not.toContain(429);
    vi.setSystemTime(Date.now() + seconds * 1000);
    expect(await statuses(t, path, 1)).not.toContain(429);
  });

  it("every other route gets 100 per 10 seconds", async () => {
    const t = deployment();
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-19T12:00:00Z") });
    const calls = await statuses(t, "/ok", 101, { method: "GET", body: undefined });

    expect(calls.slice(0, 100)).toEqual(Array(100).fill(200));
    expect(calls[100]).toBe(429);
  });

  it("never limits /get-session", async () => {
    const t = deployment();
    const calls = await statuses(t, "/get-session", 120, { method: "GET", body: undefined });

    expect(new Set(calls)).toEqual(new Set([200]));
    expect(await t.run((ctx) => ctx.db.query("rateLimits").collect())).toHaveLength(0);
  });

  it("a forged X-Forwarded-For hop does not open a new window", async () => {
    const t = deployment();
    const attempt = (forged: string) =>
      browser(t, `${forged}, 203.0.113.10`).call("/sign-in/email", { body: {} });

    for (let i = 0; i < 5; i++) expect((await attempt(`192.0.2.${i}`)).status).not.toBe(429);
    expect((await attempt("192.0.2.99")).status).toBe(429);
    expect(clientAddress(new Headers({ "x-forwarded-for": "1.1.1.1, 2.2.2.2" }))).toBe("2.2.2.2");
    expect(clientAddress(new Headers({ "cf-connecting-ip": "9.9.9.9" }))).toBe("unknown");
  });

  it.each([
    ["/sign-in/email", 5],
    ["/request-password-reset", 5],
  ])("using up %s for an address does not lock its owner out", async (path, max) => {
    const t = deployment();
    await signUp(browser(t), "ada@example.com");
    const from = (ip: string, password: string) =>
      browser(t, ip).call(path, { body: { email: "ada@example.com", password } });

    for (let i = 0; i < max; i++) await from("192.0.2.1", "not-the-password");
    expect((await from("192.0.2.1", PASSWORD)).status).toBe(429);
    expect((await from("192.0.2.2", PASSWORD)).status).toBe(200);
  });

  it.each(["/sign-in/EMAIL", "/Sign-In/email", "/sign-in/%65mail", "/api/auth/sign-in/email"])(
    "%s does not reach sign-in under the default limit",
    async (path) => {
      const t = deployment();
      await signUp(browser(t), "ada@example.com");
      const sessions = (await authRows(t, "session")).length;

      const response = await browser(t).call(path, {
        body: { email: "ada@example.com", password: PASSWORD },
      });

      expect(response.status).toBe(404);
      expect(await authRows(t, "session")).toHaveLength(sessions);
    },
  );

  it("a doubled or trailing slash does not leave the strict limit", async () => {
    expect(authPath("https://kaipu.test/api/auth//sign-in//email/")).toBe("/sign-in/email");
    expect(authPath("https://kaipu.test/api/auth/sign-in/email?x=1")).toBe("/sign-in/email");
  });

  it("stores a hash of the address, never the address or the email, and prunes it", async () => {
    const t = deployment();
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-19T12:00:00Z") });
    await browser(t).call("/sign-in/email", {
      body: { email: "ada@example.com", password: PASSWORD },
    });
    const rows = () => t.run((ctx) => ctx.db.query("rateLimits").collect());

    const stored = await rows();
    expect(stored).toHaveLength(1);
    expect(JSON.stringify(stored)).not.toContain("203.0.113.10");
    expect(JSON.stringify(stored)).not.toContain("ada@example.com");

    await t.mutation(internal.maintenance.pruneExpired, {});
    expect(await rows()).toHaveLength(1);
    vi.setSystemTime(Date.now() + 61_000);
    await t.mutation(internal.maintenance.pruneExpired, {});
    expect(await rows()).toHaveLength(0);
  });
});

describe("made-up paths", () => {
  it("share one window, so they cannot dodge the limit", async () => {
    const headers = new Headers({ "x-forwarded-for": "203.0.113.9" });
    expect(await rateLimitKey(headers, "/x1")).toBe(await rateLimitKey(headers, "/x2"));
    expect(await rateLimitKey(headers, "/x1")).not.toBe(
      await rateLimitKey(headers, "/sign-in/email"),
    );
  });
});
