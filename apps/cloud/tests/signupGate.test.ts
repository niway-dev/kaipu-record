import { describe, expect, it, vi } from "vitest";

import {
  authRows,
  browser,
  deployment,
  googleRoundTrip,
  GOOGLE_ENV,
  network,
  PASSWORD,
  signUp,
  setupTestDeployment,
  type Deployment,
} from "./helpers";

setupTestDeployment({ ...GOOGLE_ENV, SIGNUP_MODE: "" });

const signUpWith = (t: Deployment, email: string) =>
  browser(t).call("/sign-up/email", { body: { email, password: PASSWORD, name: "Ada" } });

const google = (t: Deployment, email: string) => {
  network.google = { sub: `g-${email}`, email, email_verified: true, name: "Ada" };
  return googleRoundTrip(browser(t), {
    path: "/sign-in/social",
    body: { callbackURL: "/dashboard", errorCallbackURL: "/auth/login" },
  });
};

const emails = async (t: Deployment) => (await authRows(t, "user")).map((row) => row.email);

describe("sign-up gate", () => {
  it("by default nobody can sign up, with email or with Google", async () => {
    const t = deployment();

    const response = await signUpWith(t, "ada@example.com");
    expect(response.status).toBe(422);
    expect(((await response.json()) as { code: string }).code).toBe("SIGNUP_NOT_ALLOWED");

    const callback = await google(t, "ada@example.com");
    expect(callback.status).toBe(302);
    const location = new URL(callback.headers.get("location")!, "https://kaipu.test");
    expect(location.pathname).toBe("/auth/login");
    expect(location.searchParams.get("error")).toBe("SIGNUP_NOT_ALLOWED");

    expect(await emails(t)).toEqual([]);
    expect(await authRows(t, "session")).toEqual([]);
  });

  it("an unlisted address gets the same answer whether or not it is registered", async () => {
    vi.stubEnv("SIGNUP_ALLOWED_EMAILS", "ada@example.com");
    const t = deployment();
    await signUp(browser(t), "ada@example.com");
    vi.stubEnv("SIGNUP_ALLOWED_EMAILS", "grace@example.com");
    const answer = async (email: string) => {
      const response = await signUpWith(t, email);
      return {
        status: response.status,
        headers: [...response.headers],
        body: await response.text(),
      };
    };

    const registered = await answer("ada@example.com");

    expect(registered.status).toBe(422);
    expect(JSON.parse(registered.body)).toMatchObject({ code: "SIGNUP_NOT_ALLOWED" });
    expect(await answer("nobody@example.com")).toEqual(registered);
    expect(await answer("ADA@Example.com")).toEqual(registered);
  });

  it("an allow-listed address signs up by email, compared without case or spaces", async () => {
    vi.stubEnv("SIGNUP_ALLOWED_EMAILS", " Ada@Example.com , grace@example.com");
    const t = deployment();

    expect((await signUpWith(t, "ADA@example.COM")).status).toBe(200);
    expect((await signUpWith(t, "eve@example.com")).status).toBe(422);
    expect(await emails(t)).toEqual(["ada@example.com"]);
  });

  it("an allow-listed address signs up with Google", async () => {
    vi.stubEnv("SIGNUP_ALLOWED_EMAILS", "grace@example.com");
    const t = deployment();

    const callback = await google(t, "Grace@example.com");
    expect(callback.headers.get("location")).toBe("/dashboard");
    expect(await emails(t)).toEqual(["grace@example.com"]);
  });

  it("an existing account keeps signing in after it leaves the list", async () => {
    vi.stubEnv("SIGNUP_ALLOWED_EMAILS", "ada@example.com");
    const t = deployment();
    await signUp(browser(t), "ada@example.com");
    vi.stubEnv("SIGNUP_ALLOWED_EMAILS", "");

    const response = await browser(t).call("/sign-in/email", {
      body: { email: "ada@example.com", password: PASSWORD },
    });
    expect(response.status).toBe(200);
  });

  it("SIGNUP_MODE=open accepts anyone", async () => {
    vi.stubEnv("SIGNUP_MODE", "open");
    const t = deployment();
    expect((await signUpWith(t, "anyone@example.com")).status).toBe(200);
  });
});
