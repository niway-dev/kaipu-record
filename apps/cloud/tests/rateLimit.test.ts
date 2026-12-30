import { describe, expect, it, vi } from "vitest";

import { internal } from "../convex/_generated/api";
import {
  AUTH_RATE_LIMITS,
  authPath,
  clientAddress,
  DEFAULT_RATE_LIMIT,
  limitFor,
} from "../convex/lib/authRateLimit";
import {
  browser,
  deployment,
  PASSWORD,
  signUp,
  setupTestDeployment,
  type CallOptions,
  type Deployment,
} from "./helpers";

setupTestDeployment();

/** The plan's numbers. A change here is a decision, not a refactor. */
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
  it("matches the plan's table", () => {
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

    // Another address has its own window, and this one reopens when the window ends.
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

  it("limits sign-in by email, whatever the address or the spelling", async () => {
    const t = deployment();
    const attempt = (i: number, email: string) =>
      browser(t, `192.0.2.${i}`).call("/sign-in/email", { body: { email, password: PASSWORD } });

    for (let i = 0; i < 5; i++) expect((await attempt(i, "ada@example.com")).status).toBe(401);
    expect((await attempt(20, " ADA@Example.com ")).status).toBe(429);
    expect((await attempt(21, "grace@example.com")).status).toBe(401);
  });

  it("counts the email of a form-encoded body too", async () => {
    const t = deployment();
    const attempt = (i: number) =>
      t.fetch("/api/auth/sign-in/email", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-forwarded-for": `192.0.2.${i}`,
          origin: "https://kaipu.test",
        },
        body: `email=ada%40example.com&password=${PASSWORD}`,
      });

    for (let i = 0; i < 5; i++) expect((await attempt(i)).status).toBe(401);
    expect((await attempt(9)).status).toBe(429);
  });

  it("limits a signed-in user's code transfers across addresses", async () => {
    const t = deployment();
    const client = browser(t);
    await signUp(client, "ada@example.com");
    const transfer = (i: number) =>
      client.call("/electron/transfer-user", {
        body: {},
        headers: { "x-forwarded-for": `192.0.2.${i}` },
      });

    for (let i = 0; i < 10; i++) expect((await transfer(i)).status).not.toBe(429);
    expect((await transfer(99)).status).toBe(429);
  });

  it("a doubled or trailing slash does not leave the strict limit", async () => {
    expect(authPath("https://kaipu.test/api/auth//sign-in//email/")).toBe("/sign-in/email");
    expect(authPath("https://kaipu.test/api/auth/sign-in/email?x=1")).toBe("/sign-in/email");
  });

  it("stores hashes, never an address or an email, and prunes them when they expire", async () => {
    const t = deployment();
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-19T12:00:00Z") });
    await browser(t).call("/sign-in/email", {
      body: { email: "ada@example.com", password: PASSWORD },
    });
    const rows = () => t.run((ctx) => ctx.db.query("rateLimits").collect());

    const stored = await rows();
    expect(stored).toHaveLength(2);
    expect(JSON.stringify(stored)).not.toContain("203.0.113.10");
    expect(JSON.stringify(stored)).not.toContain("ada@example.com");

    await t.mutation(internal.maintenance.pruneExpired, {});
    expect(await rows()).toHaveLength(2);
    vi.setSystemTime(Date.now() + 61_000);
    await t.mutation(internal.maintenance.pruneExpired, {});
    expect(await rows()).toHaveLength(0);
  });
});
