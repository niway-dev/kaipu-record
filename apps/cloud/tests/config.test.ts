/** A deployment with missing or wrong variables loads, and then refuses every auth request. */
import { describe, expect, it, vi } from "vitest";

import { ConfigError, getEnv } from "../convex/lib/env";
import {
  authRows,
  browser,
  deployment,
  network,
  PASSWORD,
  SITE,
  setupTestDeployment,
  type Deployment,
} from "./helpers";

setupTestDeployment();

async function expectClosed(t: Deployment) {
  const attempts = [
    browser(t).call("/get-session"),
    browser(t).call("/sign-up/email", {
      body: { email: "ada@example.com", password: PASSWORD, name: "Ada" },
    }),
  ];
  for (const response of await Promise.all(attempts)) {
    expect(response.status).toBe(503);
    expect(((await response.json()) as { code: string }).code).toBe("SERVER_NOT_CONFIGURED");
  }
  expect(await authRows(t, "user")).toEqual([]);
}

describe("deployment variables", () => {
  it("a fresh deployment with no variables loads, then fails closed", async () => {
    vi.stubEnv("BETTER_AUTH_SECRET", "");
    vi.stubEnv("SIGNUP_MODE", "");
    // `deployment()` loads http.ts, which calls createAuth to read the routes.
    await expectClosed(deployment());
    expect(network.logs.join("\n")).toContain("BETTER_AUTH_SECRET");
  });

  it("refuses a secret shorter than 32 characters", async () => {
    vi.stubEnv("BETTER_AUTH_SECRET", "too-short");
    await expectClosed(deployment());
    expect(network.logs.join("\n")).not.toContain("too-short");
  });

  it.each(["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"])("only %s set is an error", async (name) => {
    vi.stubEnv(name, "only-one");
    await expectClosed(deployment());
    const missing = name === "GOOGLE_CLIENT_ID" ? "GOOGLE_CLIENT_SECRET" : "GOOGLE_CLIENT_ID";
    expect(network.logs.join("\n")).toContain(missing);
  });

  it("Google sign-in is off when neither variable is set", async () => {
    const response = await browser(deployment()).call("/sign-in/social", {
      body: { provider: "google", callbackURL: "/" },
    });
    expect(response.status).toBe(404);
  });

  it("EMAIL_PROVIDER=resend needs a key and a sender", () => {
    vi.stubEnv("EMAIL_PROVIDER", "resend");
    expect(() => getEnv()).toThrow(ConfigError);
    expect(() => getEnv()).toThrow(/RESEND_API_KEY.*AUTH_EMAIL_FROM/);
  });

  it("defaults: site URL from Convex, email off, allowlist sign-up with nobody on it", () => {
    vi.stubEnv("SIGNUP_MODE", "");
    vi.stubEnv("CONVEX_SITE_URL", `${SITE}/`);
    expect(getEnv()).toEqual({
      authSecret: expect.any(String),
      siteUrl: SITE,
      serverName: "kaipu.test",
      google: null,
      email: null,
      signup: { mode: "allowlist", allowedEmails: [] },
      adminUserIds: [],
    });
  });

  it.each(["https://cloud.example.com#settings", "https://cloud.example.com?a=1"])(
    "refuses a SITE_URL that a path cannot be appended to: %s",
    (url) => {
      vi.stubEnv("SITE_URL", url);
      expect(() => getEnv()).toThrow(/SITE_URL/);
    },
  );

  it("reads the explicit values", () => {
    vi.stubEnv("SITE_URL", "https://cloud.example.com/");
    vi.stubEnv("SERVER_NAME", "Home server");
    vi.stubEnv("ADMIN_USER_IDS", "a, b");
    expect(getEnv()).toMatchObject({
      siteUrl: "https://cloud.example.com",
      serverName: "Home server",
      adminUserIds: ["a", "b"],
    });
  });
});
