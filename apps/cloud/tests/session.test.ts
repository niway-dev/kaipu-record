import { describe, expect, it, vi } from "vitest";

import {
  authRows,
  bearerSession,
  browser,
  deployment,
  PASSWORD,
  signUp,
  setupTestDeployment,
} from "./helpers";

setupTestDeployment();

const EMAIL = "ada@example.com";

const sessionCookie = (response: Response) =>
  response.headers.getSetCookie().find((cookie) => cookie.includes("session_token="))!;

describe("sessions", () => {
  it("sets an HttpOnly, SameSite=Lax cookie, Secure on https", async () => {
    const response = await signUp(browser(deployment()), EMAIL);

    const cookie = sessionCookie(response);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    // The attribute: the `__Secure-` name prefix also contains the word.
    expect(cookie).toMatch(/;\s*Secure(;|$)/);
    expect(cookie).not.toMatch(/Domain=/i);
  });

  it("leaves Secure off on a plain http server", async () => {
    vi.stubEnv("CONVEX_SITE_URL", "http://127.0.0.1:3211");
    const response = await browser(deployment()).call("/sign-up/email", {
      body: { email: EMAIL, password: PASSWORD, name: "Ada" },
      origin: "http://127.0.0.1:3211",
    });

    expect(sessionCookie(response)).toContain("HttpOnly");
    expect(sessionCookie(response)).not.toContain("Secure");
  });

  it("uses Better Auth's own password hash", async () => {
    const t = deployment();
    await signUp(browser(t), EMAIL);
    const [account] = await authRows(t, "account");
    // `salt:key` in hex, not the legacy server's custom scrypt format.
    expect(account!.password).toMatch(/^[0-9a-f]{32}:[0-9a-f]{128}$/);
  });

  it("sign-in, read by cookie and by bearer, then sign-out ends both", async () => {
    const t = deployment();
    await signUp(browser(t), EMAIL);
    const client = browser(t);
    const signIn = await client.call("/sign-in/email", {
      body: { email: EMAIL, password: PASSWORD },
    });
    const token = signIn.headers.get("set-auth-token")!;
    expect(await (await client.call("/get-session")).json()).toMatchObject({
      user: { email: EMAIL },
    });
    expect((await bearerSession(t, token))?.user.email).toBe(EMAIL);

    expect((await client.call("/sign-out", { body: {} })).status).toBe(200);
    expect(await (await client.call("/get-session")).json()).toBeNull();
    expect(await bearerSession(t, token)).toBeNull();
  });
});
