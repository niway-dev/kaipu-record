import { CLIENT_ADDRESS_HEADER, PROXY_SECRET_HEADER } from "@kaipu/domain/constants";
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
  network,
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
    expect(await clientAddress(new Headers({ "x-forwarded-for": "1.1.1.1, 2.2.2.2" }))).toBe(
      "2.2.2.2",
    );
    expect(await clientAddress(new Headers({ "cf-connecting-ip": "9.9.9.9" }))).toBe("unknown");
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

describe("behind a proxy that holds WEB_PROXY_SECRET", () => {
  const SECRET = "proxy-secret-proxy-secret-0123456789";
  const WRONG = "other-secret-other-secret-0123456789";
  /** What the platform reports for every request the proxy makes. */
  const PROXY = "198.51.100.200";
  const from = (address: string, secret = SECRET) => ({
    [CLIENT_ADDRESS_HEADER]: address,
    [PROXY_SECRET_HEADER]: secret,
  });

  it("counts each visitor apart on the sign-in route", async () => {
    vi.stubEnv("WEB_PROXY_SECRET", SECRET);
    const t = deployment();
    const attempt = (visitor: string) =>
      browser(t, PROXY).call("/sign-in/email", { body: {}, headers: from(visitor) });

    for (let i = 0; i < 5; i++) expect((await attempt("203.0.113.1")).status).not.toBe(429);
    expect((await attempt("203.0.113.1")).status).toBe(429);
    expect((await attempt("203.0.113.2")).status).not.toBe(429);
    expect((await attempt("2001:db8::7")).status).not.toBe(429);
  });

  it("gives a caller with a forged address and no secret no new window", async () => {
    vi.stubEnv("WEB_PROXY_SECRET", SECRET);
    const t = deployment();
    const attempt = (forged: string) =>
      browser(t).call("/sign-in/email", { body: {}, headers: { [CLIENT_ADDRESS_HEADER]: forged } });

    for (let i = 0; i < 5; i++) expect((await attempt(`192.0.2.${i}`)).status).not.toBe(429);
    expect((await attempt("192.0.2.99")).status).toBe(429);
  });

  it.each<[string, string | undefined, Record<string, string>]>([
    ["a wrong secret", SECRET, from("192.0.2.1", WRONG)],
    ["no secret configured", undefined, from("192.0.2.1")],
    ["a secret too short to be one", "short-secret", from("192.0.2.1", "short-secret")],
    ["no secret sent", SECRET, { [CLIENT_ADDRESS_HEADER]: "192.0.2.1" }],
    ["no address", SECRET, { [PROXY_SECRET_HEADER]: SECRET }],
    ["an empty address", SECRET, from("")],
    ["an invalid address", SECRET, from("not-an-address")],
    ["a list of addresses", SECRET, from("192.0.2.1, 192.0.2.2")],
  ])("keeps x-forwarded-for with %s", async (_, configured, headers) => {
    if (configured) vi.stubEnv("WEB_PROXY_SECRET", configured);
    const sent = new Headers({ ...headers, "x-forwarded-for": "1.1.1.1, 2.2.2.2" });

    expect(await clientAddress(sent)).toBe("2.2.2.2");
  });

  it("warns once, naming no value, when the two sides drifted apart", async () => {
    vi.stubEnv("WEB_PROXY_SECRET", SECRET);
    vi.resetModules();
    const fresh = await import("../convex/lib/authRateLimit");
    const headers = new Headers(from("192.0.2.1", WRONG));

    await fresh.clientAddress(headers);
    await fresh.clientAddress(headers);

    expect(network.logs.filter((line) => line.includes("WEB_PROXY_SECRET"))).toHaveLength(1);
    const logged = network.logs.join(" ");
    for (const value of [SECRET, WRONG, "192.0.2.1"]) expect(logged).not.toContain(value);
  });

  it.each([
    ["the platform reports the proxy alone", PROXY],
    ["the proxy forwards a list", `203.0.113.55, ${PROXY}`],
  ])("records the visitor on the session when %s", async (_, forwardedFor) => {
    vi.stubEnv("WEB_PROXY_SECRET", SECRET);
    const t = deployment();

    const response = await browser(t, forwardedFor).call("/sign-up/email", {
      body: { email: "ada@example.com", password: PASSWORD, name: "Ada" },
      headers: from("203.0.113.55"),
    });

    expect(response.status).toBe(200);
    const sessions = await authRows(t, "session");
    expect(sessions.map((session) => session.ipAddress)).toEqual(["203.0.113.55"]);
    expect(JSON.stringify(sessions)).not.toContain(SECRET);
    expect(network.logs.join(" ")).not.toContain(SECRET);
  });
});
