import { beforeEach, describe, expect, it } from "vitest";
import {
  accessJwt,
  call,
  cookiesOf,
  OPERATOR,
  ORIGIN,
  resetDb,
  STRANGER,
  testEnv,
} from "./helpers";

async function users() {
  const { results } = await testEnv.DB.prepare('select email, emailVerified from "user"').all<{
    email: string;
    emailVerified: number;
  }>();
  return results;
}

type CallOptions = Parameters<typeof call>[1];
type EnvOverride = NonNullable<CallOptions>["env"];

async function login(email = OPERATOR, env?: EnvOverride) {
  const res = await call("/api/auth/cf-access/session", {
    method: "POST",
    jwt: await accessJwt(email),
    headers: { origin: ORIGIN },
    ...(env ? { env } : {}),
  });
  return { res, cookie: cookiesOf(res) };
}

describe("cf-access session", () => {
  beforeEach(resetDb);

  it("refuses a valid JWT of someone who is not an operator", async () => {
    const res = await call("/api/auth/cf-access/session", {
      method: "POST",
      jwt: await accessJwt(STRANGER),
      headers: { origin: ORIGIN },
    });
    expect(res.status).toBe(403);
    expect(res.headers.getSetCookie()).toHaveLength(0);
    expect(await users()).toEqual([]);
  });

  it("names the JWT email in the 403, so the panel can say who is signed in", async () => {
    const res = await call("/api/auth/cf-access/session", {
      method: "POST",
      jwt: await accessJwt(STRANGER),
      headers: { origin: ORIGIN },
    });
    expect(await res.json()).toMatchObject({ message: "Not an operator", email: STRANGER });
  });

  it("treats an empty operator list as nobody", async () => {
    const { res } = await login(OPERATOR, { OPERATOR_EMAILS: " , " });
    expect(res.status).toBe(403);
  });

  it("says plainly when the Access settings are not configured", async () => {
    for (const override of [{ ACCESS_TEAM_DOMAIN: "" }, { ACCESS_AUD: "" }, { ACCESS_AUD: "  " }]) {
      const { res, cookie } = await login(OPERATOR, override);
      expect(res.status, JSON.stringify(override)).toBe(503);
      expect(await res.json()).toEqual({
        error: "access_not_configured",
        message: "Access is not configured",
      });
      expect(cookie).toBe("");
    }
    expect(await users()).toEqual([]);
  });

  it("answers 401, not 403, without a JWT", async () => {
    const res = await call("/api/auth/cf-access/session", {
      method: "POST",
      headers: { origin: ORIGIN },
    });
    expect(res.status).toBe(401);
  });

  it("gives an operator a session cookie and creates the user once, verified", async () => {
    const first = await login();
    expect(first.res.status).toBe(200);
    expect(first.cookie).not.toBe("");
    expect(await first.res.json()).toEqual({ ok: true, email: OPERATOR });
    expect(await users()).toEqual([{ email: OPERATOR, emailVerified: 1 }]);

    const second = await login();
    expect(second.res.status).toBe(200);
    expect(await users()).toHaveLength(1);
  });

  it("handles two overlapping first sign-ins without a 500", async () => {
    const jwt = await accessJwt(OPERATOR);
    const results = await Promise.all([
      call("/api/auth/cf-access/session", { method: "POST", jwt, headers: { origin: ORIGIN } }),
      call("/api/auth/cf-access/session", { method: "POST", jwt, headers: { origin: ORIGIN } }),
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    expect(await users()).toEqual([{ email: OPERATOR, emailVerified: 1 }]);
  });

  it("reuses the current session on later page loads instead of creating a new row", async () => {
    const jwt = await accessJwt(OPERATOR);
    const first = await login();
    expect(first.res.status).toBe(200);
    const before = await testEnv.DB.prepare("select token from session").all<{ token: string }>();
    expect(before.results).toHaveLength(1);

    const second = await call("/api/auth/cf-access/session", {
      method: "POST",
      jwt,
      cookie: first.cookie,
      headers: { origin: ORIGIN },
    });
    expect(second.status).toBe(200);
    const after = await testEnv.DB.prepare("select token from session").all<{ token: string }>();
    expect(after.results).toEqual(before.results);
  });

  it("matches the operator list and the JWT email case-insensitively", async () => {
    const res = await call("/api/auth/cf-access/session", {
      method: "POST",
      jwt: await accessJwt("Operator@Example.COM"),
      env: { OPERATOR_EMAILS: " Other@x.com , OPERATOR@example.com " },
      headers: { origin: ORIGIN },
    });
    expect(res.status).toBe(200);
    expect((await users())[0]?.email).toBe(OPERATOR);
  });

  it("ends the session on sign-out, so its cookie no longer opens the operator API", async () => {
    const jwt = await accessJwt(OPERATOR);
    const { cookie } = await login();
    expect((await call("/api/auth/features/config", { jwt, cookie })).status).toBe(200);

    const out = await call("/api/auth/sign-out", {
      method: "POST",
      jwt,
      cookie,
      headers: { origin: ORIGIN },
      body: {},
    });
    expect(out.status).toBe(200);
    expect((await call("/api/auth/features/config", { jwt, cookie })).status).toBe(401);
  });

  it("lasts 8 hours", async () => {
    await login();
    const row = await testEnv.DB.prepare("select expiresAt from session").first<{
      expiresAt: number | string;
    }>();
    const hours = (new Date(row!.expiresAt).getTime() - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(7.9);
    expect(hours).toBeLessThanOrEqual(8);
  });

  it("has no other way to sign in or sign up", async () => {
    const jwt = await accessJwt(OPERATOR);
    const attempts: [string, unknown][] = [
      [
        "/api/auth/sign-up/email",
        { email: STRANGER, password: "correct-horse-battery", name: "x" },
      ],
      ["/api/auth/sign-in/email", { email: OPERATOR, password: "correct-horse-battery" }],
      ["/api/auth/sign-in/social", { provider: "github" }],
      ["/api/auth/sign-in/anonymous", {}],
    ];
    for (const [path, body] of attempts) {
      const res = await call(path, { method: "POST", jwt, body, headers: { origin: ORIGIN } });
      expect(res.status, path).toBeGreaterThanOrEqual(400);
      expect(res.headers.getSetCookie(), path).toHaveLength(0);
    }
    expect(await users()).toEqual([]);
  });

  it("refuses to start without a 32+ character BETTER_AUTH_SECRET", async () => {
    for (const secret of ["", "   ", "short"]) {
      const res = await call("/api/auth/cf-access/session", {
        method: "POST",
        jwt: await accessJwt(OPERATOR),
        env: { BETTER_AUTH_SECRET: secret },
        headers: { origin: ORIGIN },
      });
      expect(res.status, secret).toBe(503);
      expect(await res.json()).toMatchObject({
        error: "not_configured",
        message: "BETTER_AUTH_SECRET is missing or shorter than 32 characters",
      });
      expect(res.headers.getSetCookie()).toHaveLength(0);
    }
    expect(await users()).toEqual([]);
  });

  it("answers a cookie POST from another origin with a refusal", async () => {
    const jwt = await accessJwt(OPERATOR);
    const { cookie } = await login();
    const res = await call("/api/auth/sign-out", {
      method: "POST",
      jwt,
      cookie,
      headers: { origin: "https://evil.example" },
      body: {},
    });
    expect(res.status).toBe(403);
  });
});
