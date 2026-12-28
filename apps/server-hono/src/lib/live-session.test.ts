/**
 * The 10-minute session cookie cache must not be enough to gain lasting access: the endpoints
 * that link accounts, edit the user or mint a desktop code read the session from the database.
 */
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { describe, expect, it } from "vitest";
import { desktopAuthPlugin } from "./desktop-auth";

process.env.DATABASE_URL ??= "postgresql://user:password@localhost:5432/kaipu_test";

const { baseConfig } = await import("@kaipu/infra-auth");

const ORIGIN = "http://localhost:3000";

async function revokedBrowser({ revoke = true } = {}) {
  const db: Record<string, unknown[]> = {
    user: [],
    session: [],
    account: [],
    verification: [],
    rateLimit: [],
  };
  const auth = betterAuth({
    ...baseConfig,
    database: memoryAdapter(db),
    secret: "test-secret-at-least-32-characters-long!!",
    baseURL: ORIGIN,
    plugins: [...(baseConfig.plugins ?? []), desktopAuthPlugin()],
  });
  const signUp = await auth.handler(
    new Request(`${ORIGIN}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ email: "a@example.com", password: "password-1234", name: "A" }),
    }),
  );
  const cookie = signUp.headers
    .getSetCookie()
    .map((raw) => raw.split(";")[0])
    .join("; ");
  if (revoke) db.session!.length = 0;
  // The signed token the desktop app sends instead of a cookie.
  const bearerToken = decodeURIComponent(
    cookie.match(/better-auth\.session_token=([^;]+)/)?.[1] ?? "",
  );
  const call = (path: string, body?: object, extra: Record<string, string> = {}) =>
    auth.handler(
      new Request(`${ORIGIN}/api/auth${path}`, {
        method: body ? "POST" : "GET",
        headers: { "content-type": "application/json", origin: ORIGIN, cookie, ...extra },
        body: body ? JSON.stringify(body) : undefined,
      }),
    );
  return { db, call, bearerToken };
}

describe("a revoked session that is still in the cookie cache", () => {
  it("is still readable, which is what the cache does", async () => {
    const { call } = await revokedBrowser();
    expect(await (await call("/get-session")).json()).not.toBeNull();
  });

  it.each([
    ["/electron/transfer-user?client_id=kaipu-desktop&state=s&code_challenge=c", {}],
    ["/link-social", { provider: "google" }],
    ["/unlink-account", { accountId: "any" }],
    ["/update-user", { name: "Someone else" }],
    ["/list-sessions", undefined],
  ])("is refused by %s", async (path, body) => {
    const { db, call } = await revokedBrowser();
    expect((await call(path, body)).status).toBe(401);
    expect(db.verification).toHaveLength(0);
  });

  it("is refused when a bearer token travels with the cached cookie", async () => {
    const { call, bearerToken } = await revokedBrowser();
    const headers = { authorization: `Bearer ${bearerToken}` };
    expect((await call("/update-user", { name: "Someone else" }, headers)).status).toBe(401);
  });

  it("leaves a live session working on those endpoints", async () => {
    const { db, call } = await revokedBrowser({ revoke: false });
    expect((await call("/update-user", { name: "Someone else" })).status).toBe(200);
    expect(db.user).toMatchObject([{ name: "Someone else" }]);
  });
});
