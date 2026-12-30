import { describe, expect, it, vi } from "vitest";

import {
  authRows,
  browser,
  deployment,
  EMAIL_ENV,
  events,
  network,
  PASSWORD,
  SITE,
  signInStatus,
  signUp,
  setupTestDeployment,
  userByEmail,
  type Deployment,
} from "./helpers";

setupTestDeployment(EMAIL_ENV);

const EMAIL = "ada@example.com";

const linkIn = (text: string) => new URL(/https:\/\/\S+token=[^\s\])]+/.exec(text)![0]);

async function requestReset(t: Deployment, email = EMAIL, language = "en") {
  return browser(t).call("/request-password-reset", {
    body: { email },
    headers: { "accept-language": language },
  });
}

async function resetPassword(t: Deployment, token: string, newPassword: string) {
  return browser(t).call("/reset-password", { body: { token, newPassword } });
}

/** `verify-email` answers with a redirect; the link's path below `/api/auth` is what to call. */
async function follow(t: Deployment, link: URL) {
  return browser(t).call(`${link.pathname.replace("/api/auth", "")}${link.search}`, {
    origin: null,
  });
}

describe("verification email", () => {
  it("is sent on sign-up, verifies the address and does not sign in", async () => {
    const t = deployment();
    await signUp(browser(t), EMAIL);

    const [email] = network.emails;
    expect(email).toMatchObject({ to: EMAIL, subject: "Verify your Kaipu email" });
    const link = linkIn(email!.text);
    expect(link.origin).toBe(SITE);
    expect(link.pathname).toBe("/api/auth/verify-email");
    expect(link.searchParams.get("callbackURL")).toBe(`${SITE}/auth/email-verified`);

    const sessions = (await authRows(t, "session")).length;
    const response = await follow(t, link);
    expect(response.status).toBe(302);
    expect(response.headers.getSetCookie().join()).not.toContain("session_token");
    expect((await userByEmail(t, EMAIL)).emailVerified).toBe(true);
    expect(await authRows(t, "session")).toHaveLength(sessions);
  });

  it.each([
    [23 * 60, true],
    [24 * 60 + 1, false],
  ])("after %i minutes the link works: %s", async (minutes, works) => {
    const t = deployment();
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-19T12:00:00Z") });
    await signUp(browser(t), EMAIL);

    vi.setSystemTime(Date.now() + minutes * 60_000);
    await follow(t, linkIn(network.emails[0]!.text));
    expect((await userByEmail(t, EMAIL)).emailVerified).toBe(works);
  });

  it("follows Accept-Language", async () => {
    const t = deployment();
    await browser(t).call("/sign-up/email", {
      body: { email: EMAIL, password: PASSWORD, name: "Ada" },
      headers: { "accept-language": "es-PE,es;q=0.9" },
    });
    expect(network.emails[0]!.subject).toBe("Verifica tu correo de Kaipu");
  });
});

describe("password reset", () => {
  async function withReset() {
    const t = deployment();
    const client = browser(t);
    await signUp(client, EMAIL);
    network.emails = [];
    expect((await requestReset(t)).status).toBe(200);
    const link = linkIn(network.emails[0]!.text);
    return { t, client, link, token: link.searchParams.get("token")! };
  }

  it("links to the web reset page, once, and signs every session out", async () => {
    const { t, client, link, token } = await withReset();
    expect(link.origin).toBe(SITE);
    expect(link.pathname).toBe("/auth/reset-password");

    expect((await resetPassword(t, token, "another-password-1")).status).toBe(200);
    expect(await (await client.call("/get-session")).json()).toBeNull();
    expect(await signInStatus(t, EMAIL)).toBe(401);
    expect(await signInStatus(t, EMAIL, "another-password-1")).toBe(200);
    expect((await resetPassword(t, token, "a-third-password-1")).status).toBe(400);
  });

  it.each([
    [59, 200],
    [61, 400],
  ])("after %i minutes answers %i", async (minutes, status) => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-19T12:00:00Z") });
    const { t, token } = await withReset();

    vi.setSystemTime(Date.now() + minutes * 60_000);
    expect((await resetPassword(t, token, "another-password-1")).status).toBe(status);
  });
});

describe("a send failure never says whether the account exists", () => {
  it.each(["/request-password-reset", "/send-verification-email"])("%s", async (path) => {
    const t = deployment();
    await signUp(browser(t), EMAIL);
    network.emailFails = true;
    network.logs = [];
    const answer = async (email: string) => {
      const response = await browser(t).call(path, { body: { email } });
      return { status: response.status, body: await response.json() };
    };

    const known = await answer(EMAIL);
    expect(known.status).toBe(200);
    expect(known).toEqual(await answer("nobody@example.com"));
    expect(events().map((e) => e.name)).toContain("auth.email.failed");
    expect(network.logs.join("\n")).not.toContain(EMAIL);
    expect(network.logs.join("\n")).not.toContain("token=");
  });

  it("sign-up still succeeds when the verification email is refused", async () => {
    const t = deployment();
    network.emailFails = true;
    await signUp(browser(t), EMAIL);
  });
});

describe("EMAIL_PROVIDER=none", () => {
  it("sends nothing and answers the same", async () => {
    vi.stubEnv("EMAIL_PROVIDER", "none");
    const t = deployment();
    await signUp(browser(t), EMAIL);
    expect((await requestReset(t)).status).toBe(200);
    expect(network.emails).toEqual([]);
    expect(events().map((e) => e.name)).toContain("auth.email.skipped");
    expect(network.logs.join("\n")).not.toContain(EMAIL);
  });
});
