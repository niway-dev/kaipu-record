/**
 * Desktop sign-in through the browser, through the real app. Ported from
 * `apps/server-hono/src/lib/desktop-auth.flow.test.ts`.
 */
import { DESKTOP_AUTH_CLIENT_ID, DESKTOP_AUTH_ORIGIN } from "@kaipu/domain/constants";
import { describe, expect, it, vi } from "vitest";

import { internal } from "../convex/_generated/api";
import {
  authRows,
  bearerSession,
  browser,
  deployment,
  googleRoundTrip,
  GOOGLE_ENV,
  network,
  PASSWORD,
  signUp,
  setupTestDeployment,
  userByEmail,
  type Browser,
  type Deployment,
} from "./helpers";

setupTestDeployment(GOOGLE_ENV);

const EMAIL = "ada@example.com";

const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");

const random = (size: number) => base64url(crypto.getRandomValues(new Uint8Array(size)));

/** What the desktop does before opening the browser: a verifier it keeps, and its S256 hash. */
async function pkce() {
  const verifier = random(32);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: base64url(new Uint8Array(digest)), state: random(16) };
}
type Pkce = Awaited<ReturnType<typeof pkce>>;

const electronQuery = (p: Pkce, clientId = DESKTOP_AUTH_CLIENT_ID) =>
  new URLSearchParams({
    client_id: clientId,
    code_challenge: p.challenge,
    state: p.state,
  }).toString();

/** The readable `<prefix>.<client id>` cookie the web page hands to the app. */
function redirectCookie(client: Browser): { identifier: string; state: string } | null {
  const value = client.get(`better-auth.${DESKTOP_AUTH_CLIENT_ID}`);
  if (!value) return null;
  const base64 = decodeURIComponent(value).replace(/-/g, "+").replace(/_/g, "/");
  return JSON.parse(atob(base64)) as { identifier: string; state: string };
}

async function webSignIn(t: Deployment, p: Pkce, clientId?: string) {
  const client = browser(t);
  const response = await client.call(`/sign-in/email?${electronQuery(p, clientId)}`, {
    body: { email: EMAIL, password: PASSWORD },
  });
  expect(response.status).toBe(200);
  const body = (await response.json()) as { electron_authorization_code?: string };
  return { client, code: body.electron_authorization_code };
}

const exchange = (
  t: Deployment,
  body: { token: string; state: string; code_verifier: string },
  origin: string = DESKTOP_AUTH_ORIGIN,
) => browser(t, "203.0.113.50").call("/electron/token", { body, origin });

async function withAccount() {
  const t = deployment();
  await signUp(browser(t), EMAIL);
  return t;
}

const electronRows = async (t: Deployment) =>
  (await authRows(t, "verification")).filter((row) =>
    String(row.identifier).startsWith("electron:"),
  );

describe("desktop sign-in through the browser", () => {
  it("signs in on the web, exchanges the code and gets a signed bearer token for a new session", async () => {
    const t = await withAccount();
    const p = await pkce();

    const { client, code } = await webSignIn(t, p);
    expect(code).toMatch(/^[A-Za-z0-9]{32}$/);
    expect(redirectCookie(client)).toEqual({ identifier: code, state: p.state });
    expect((await electronRows(t)).map((row) => row.identifier)).toEqual([`electron:${code}`]);

    const before = (await authRows(t, "session")).length;
    const response = await exchange(t, {
      token: code!,
      state: p.state,
      code_verifier: p.verifier,
    });
    expect(response.status).toBe(200);
    const exchanged = (await response.json()) as { token: string; user: { email: string } };
    expect(exchanged.user.email).toBe(EMAIL);
    expect((await authRows(t, "session")).length).toBe(before + 1);

    const signed = response.headers.get("set-auth-token")!;
    expect(signed.startsWith(`${exchanged.token}.`)).toBe(true);
    expect((await bearerSession(t, signed))?.user.email).toBe(EMAIL);
    expect(await bearerSession(t, exchanged.token)).toBeNull();
    expect(await electronRows(t)).toHaveLength(0);
  });

  it("transfers a visitor who is already signed in on the web", async () => {
    const t = await withAccount();
    const client = browser(t);
    await client.call("/sign-in/email", { body: { email: EMAIL, password: PASSWORD } });

    const p = await pkce();
    const response = await client.call(`/electron/transfer-user?${electronQuery(p)}`, { body: {} });
    expect(response.status).toBe(200);
    const { electron_authorization_code: code } = (await response.json()) as {
      electron_authorization_code: string;
    };
    expect(redirectCookie(client)).toEqual({ identifier: code, state: p.state });

    const exchanged = await exchange(t, { token: code, state: p.state, code_verifier: p.verifier });
    expect(exchanged.status).toBe(200);
    expect(exchanged.headers.get("set-auth-token")).toBeTruthy();
  });

  it("keeps the query across a Google round trip and still redirects to the done page", async () => {
    const t = deployment();
    network.google = { sub: "g-ada", email: EMAIL, email_verified: true, name: "Ada" };
    const p = await pkce();
    const done = `/auth/desktop/done?${electronQuery(p)}`;
    const client = browser(t);

    const callback = await googleRoundTrip(client, {
      path: `/sign-in/social?${electronQuery(p)}` as "/sign-in/social",
      body: { callbackURL: done, newUserCallbackURL: done },
    });

    expect(callback.status).toBe(302);
    expect(callback.headers.get("location")).toBe(done);
    const cookie = redirectCookie(client)!;
    expect(cookie.state).toBe(p.state);
    const exchanged = await exchange(t, {
      token: cookie.identifier,
      state: p.state,
      code_verifier: p.verifier,
    });
    expect(exchanged.status).toBe(200);
    expect(exchanged.headers.get("set-auth-token")).toBeTruthy();
  });

  it("mints a code on sign-up too, so a new user lands in the app", async () => {
    const t = deployment();
    const p = await pkce();
    const response = await browser(t).call(`/sign-up/email?${electronQuery(p)}`, {
      body: { email: EMAIL, password: PASSWORD, name: "Ada" },
    });
    const { electron_authorization_code: code } = (await response.json()) as {
      electron_authorization_code: string;
    };
    const exchanged = await exchange(t, { token: code, state: p.state, code_verifier: p.verifier });
    expect(exchanged.status).toBe(200);
  });

  it("rejects a wrong PKCE verifier, and the attempt burns the code", async () => {
    const t = await withAccount();
    const p = await pkce();
    const code = (await webSignIn(t, p)).code!;

    const wrong = await exchange(t, {
      token: code,
      state: p.state,
      code_verifier: (await pkce()).verifier,
    });
    expect(wrong.status).toBe(400);
    expect(wrong.headers.get("set-auth-token")).toBeNull();

    const retry = await exchange(t, { token: code, state: p.state, code_verifier: p.verifier });
    expect(retry.status).toBe(404);
  });

  it("rejects a reused code", async () => {
    const t = await withAccount();
    const p = await pkce();
    const code = (await webSignIn(t, p)).code!;
    const body = { token: code, state: p.state, code_verifier: p.verifier };

    expect((await exchange(t, body)).status).toBe(200);
    const reuse = await exchange(t, body);
    expect(reuse.status).toBe(404);
    expect(reuse.headers.get("set-auth-token")).toBeNull();
  });

  it("refuses the token exchange for a blocked account", async () => {
    const t = await withAccount();
    const p = await pkce();
    const code = (await webSignIn(t, p)).code!;
    const user = await userByEmail(t, EMAIL);
    await t.mutation(internal.accessRules.block, { userId: user._id as string });

    const response = await exchange(t, { token: code, state: p.state, code_verifier: p.verifier });

    expect(response.status).not.toBe(200);
    expect(response.headers.get("set-auth-token")).toBeNull();
    expect(await authRows(t, "session")).toEqual([]);
  });

  it.each([
    ["older than 300 s is rejected", 301, 404],
    ["just inside its 300 s lifetime is accepted", 290, 200],
  ])("a code %s", async (_label, age, status) => {
    const t = await withAccount();
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-19T12:00:00Z") });
    const p = await pkce();
    const code = (await webSignIn(t, p)).code!;

    vi.setSystemTime(Date.now() + age * 1000);
    const response = await exchange(t, { token: code, state: p.state, code_verifier: p.verifier });
    expect(response.status).toBe(status);
  });

  it("rejects a wrong state", async () => {
    const t = await withAccount();
    const p = await pkce();
    const code = (await webSignIn(t, p)).code!;

    const response = await exchange(t, {
      token: code,
      state: "someone-elses-state",
      code_verifier: p.verifier,
    });
    expect(response.status).toBe(400);
    expect(response.headers.get("set-auth-token")).toBeNull();
  });

  it("mints nothing for a client_id other than the desktop's", async () => {
    const t = await withAccount();
    const p = await pkce();

    const { client, code } = await webSignIn(t, p, "not-kaipu");
    expect(code).toBeUndefined();
    expect(redirectCookie(client)).toBeNull();
    expect(await electronRows(t)).toHaveLength(0);

    const transfer = await client.call(`/electron/transfer-user?${electronQuery(p, "not-kaipu")}`, {
      body: {},
    });
    expect(transfer.status).toBe(400);
  });

  it("trusts the desktop's bare-scheme Origin and still refuses an unknown one", async () => {
    const t = deployment();
    // A request that carries a cookie is always origin-checked.
    const headers = { cookie: "__Secure-better-auth.session_token=anything" };
    const body = { token: "x".repeat(32), state: "s", code_verifier: "v" };
    const call = (origin: string) => browser(t).call("/electron/token", { body, origin, headers });

    // Passes the origin check and reaches the handler, which finds no such code.
    expect((await call(DESKTOP_AUTH_ORIGIN)).status).toBe(404);
    expect((await call("https://evil.example")).status).toBe(403);
  });

  it("accepts email sign-in from the desktop main process, and nothing without an Origin it trusts", async () => {
    const t = await withAccount();
    const headers = { cookie: "__Secure-better-auth.session_token=anything" };
    const signIn = (origin: string | null) =>
      browser(t).call("/sign-in/email", {
        body: { email: EMAIL, password: PASSWORD },
        origin,
        headers,
      });

    expect((await signIn("kaipu-record://app")).status).toBe(200);
    const missing = await signIn(null);
    expect(missing.status).toBe(403);
    expect(((await missing.json()) as { code: string }).code).toBe("MISSING_OR_NULL_ORIGIN");
    expect((await signIn("https://evil.example")).status).toBe(403);
  });
});
