import { describe, expect, it, vi } from "vitest";

import { internal } from "../convex/_generated/api";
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
  userByEmail,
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
const rules = (t: Deployment) => t.run((ctx) => ctx.db.query("accessRules").collect());
const invite = (t: Deployment, addresses: string[]) =>
  t.mutation(internal.accessRules.invite, { emails: addresses });

const answer = async (t: Deployment, email: string) => {
  const response = await signUpWith(t, email);
  return {
    status: response.status,
    headers: [...response.headers],
    body: await response.text(),
  };
};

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

  it("an invited address signs up by email, ignoring case and spaces, and its rule is gone after", async () => {
    const t = deployment();
    await invite(t, [" Ada@Example.com "]);

    expect((await signUpWith(t, "ADA@example.COM")).status).toBe(200);

    expect(await emails(t)).toEqual(["ada@example.com"]);
    expect(await rules(t)).toEqual([]);
  });

  it("an invited address signs up with Google, ignoring case and spaces, and its rule is gone after", async () => {
    const t = deployment();
    await invite(t, [" Grace@Example.com "]);

    const callback = await google(t, "Grace@example.com");

    expect(callback.headers.get("location")).toBe("/dashboard");
    expect(await emails(t)).toEqual(["grace@example.com"]);
    expect(await rules(t)).toEqual([]);
  });

  it("registered, unknown and blocked addresses get the identical refusal in allowlist mode", async () => {
    vi.stubEnv("SIGNUP_ALLOWED_EMAILS", "ada@example.com,blocked@example.com");
    const t = deployment();
    await signUp(browser(t), "ada@example.com");
    await signUp(browser(t), "blocked@example.com");
    const blocked = await userByEmail(t, "blocked@example.com");
    await t.mutation(internal.accessRules.block, { userId: blocked._id as string });
    vi.stubEnv("SIGNUP_ALLOWED_EMAILS", "");

    const registered = await answer(t, "ada@example.com");
    expect(registered.status).toBe(422);
    expect(JSON.parse(registered.body)).toMatchObject({ code: "SIGNUP_NOT_ALLOWED" });
    expect(await answer(t, "nobody@example.com")).toEqual(registered);
    expect(await answer(t, "blocked@example.com")).toEqual(registered);
    expect(await answer(t, "ADA@Example.com")).toEqual(registered);
  });

  it("a short password answers the same for invited and unknown addresses", async () => {
    const t = deployment();
    await invite(t, ["ada@example.com"]);
    const short = (email: string) =>
      browser(t).call("/sign-up/email", {
        body: { email, password: "short", name: "Ada" },
      });
    const read = async (response: Response) => ({
      status: response.status,
      headers: [...response.headers],
      body: await response.text(),
    });

    const invited = await read(await short("ada@example.com"));
    const unknown = await read(await short("nobody@example.com"));

    expect(invited.status).toBe(400);
    expect(invited).toEqual(unknown);
    expect(await rules(t)).toHaveLength(1);
  });

  it("open mode refuses a blocked address that has no account yet", async () => {
    vi.stubEnv("SIGNUP_MODE", "open");
    const t = deployment();
    await t.run((ctx) =>
      ctx.db.insert("accessRules", {
        email: "nobody@example.com",
        kind: "blocked",
        createdAt: Date.now(),
      }),
    );

    const response = await signUpWith(t, "nobody@example.com");

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ code: "SIGNUP_NOT_ALLOWED" });
    expect(await emails(t)).toEqual([]);
  });

  it("open mode answers a blocked registered address like any other registered one on sign-up", async () => {
    vi.stubEnv("SIGNUP_MODE", "open");
    const t = deployment();
    await signUp(browser(t), "blocked@example.com");
    await signUp(browser(t), "plain@example.com");
    const user = await userByEmail(t, "blocked@example.com");
    await t.mutation(internal.accessRules.block, { userId: user._id as string });

    const blocked = await answer(t, "blocked@example.com");
    const registered = await answer(t, "plain@example.com");

    expect(blocked.status).toBe(422);
    expect(blocked).toEqual(registered);
  });

  it("a consumed invitation leaves an account that keeps signing in with no rule", async () => {
    const t = deployment();
    await invite(t, ["ada@example.com"]);
    await signUp(browser(t), "ada@example.com");
    expect(await rules(t)).toEqual([]);

    const response = await browser(t).call("/sign-in/email", {
      body: { email: "ada@example.com", password: PASSWORD },
    });

    expect(response.status).toBe(200);
  });
});
