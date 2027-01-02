/** `/api/v1` itself: who gets in, what a stray path answers, and the account's own routes. */
import { describe, expect, it, vi } from "vitest";

import { internal } from "../convex/_generated/api";
import { api, data, signedIn } from "./apiClient";
import {
  browser,
  deployment,
  EMAIL_ENV,
  GOOGLE_ENV,
  googleRoundTrip,
  network,
  PASSWORD,
  setupTestDeployment,
  signInStatus,
  userByEmail,
} from "./helpers";

setupTestDeployment(GOOGLE_ENV);

const W = "11111111-1111-4111-8111-111111111111";
const entry = {
  name: "Work",
  color: "sky",
  initials: "WK",
  connection: { kind: "local" },
};

describe("sessions", () => {
  it("answers health without one, and never lets an answer be cached", async () => {
    const t = deployment();

    const health = await api(t, "/health");

    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ status: "healthy" });
    expect(health.headers.get("cache-control")).toBe("private, no-store");
  });

  it("refuses every private route without one", async () => {
    const t = deployment();
    const routes: [string, string][] = [
      ["GET", "/me/entitlements"],
      ["GET", "/me/storage"],
      ["POST", "/me/notices/take"],
      ["GET", "/assets"],
      ["GET", "/workspace-directory"],
    ];

    for (const [method, path] of routes) {
      const response = await api(t, path, { method });
      expect(response.status, `${method} ${path}`).toBe(401);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
    }
  });

  it("takes a signed bearer token or the cookie, and not a bare session id", async () => {
    const t = deployment();
    const ada = await signedIn(t, "ada@example.com");

    expect((await ada.call("/me/storage")).status).toBe(200);
    expect((await ada.browserCall("/me/storage")).status).toBe(200);
    const bare = ada.token.split(".")[0]!;
    const response = await api(t, "/me/storage", {
      headers: { authorization: `Bearer ${bare}` },
    });
    expect(response.status).toBe(401);
  });

  it("stops accepting a session on the call after sign-out", async () => {
    const t = deployment();
    const ada = await signedIn(t, "ada@example.com");
    expect((await ada.call("/me/storage")).status).toBe(200);

    expect((await ada.client.call("/sign-out", { body: {} })).status).toBe(200);

    expect((await ada.call("/me/storage")).status).toBe(401);
  });
});

describe("cross-site writes", () => {
  const put = { method: "PUT", body: entry };
  const listOf = (ada: Awaited<ReturnType<typeof signedIn>>) =>
    ada.call("/workspace-directory").then((response) => data<{ entries: unknown[] }>(response));

  it.each([
    ["a foreign Origin", { origin: "https://evil.example" }],
    ["an opaque Origin", { origin: "null" }],
    ["no Origin and no fetch metadata", { origin: "" }],
  ])("refuses a cookie write with %s", async (_name, headers) => {
    const t = deployment();
    const ada = await signedIn(t, "ada@example.com");

    const response = await ada.browserCall(`/workspace-directory/${W}`, { ...put, headers });

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      data: null,
      error: { message: "Cross-site request rejected" },
    });
    expect((await listOf(ada)).entries).toEqual([]);
  });

  it("allows the same write with a bearer token, which no other site can attach", async () => {
    const t = deployment();
    const ada = await signedIn(t, "ada@example.com");

    const response = await ada.call(`/workspace-directory/${W}`, {
      ...put,
      headers: { origin: "https://evil.example" },
    });

    expect(response.status).toBe(200);
  });

  it("checks every write method, and lets this origin write", async () => {
    const t = deployment();
    const ada = await signedIn(t, "ada@example.com");
    const foreign = { origin: "https://evil.example" };

    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      const response = await ada.browserCall("/anything", { method, headers: foreign });
      expect(response.status, method).toBe(403);
    }
    expect((await ada.browserCall(`/workspace-directory/${W}`, put)).status).toBe(200);
    expect((await ada.browserCall("/me/storage", { headers: foreign })).status).toBe(200);
  });
});

describe("paths that do not exist", () => {
  it("answers JSON 404 under /api and /ops", async () => {
    const t = deployment();

    for (const path of ["/api/x", "/api/v1/x", "/api/v1/recordings", "/api/v2/me", "/ops/flags"]) {
      for (const method of ["GET", "POST"]) {
        const response = await t.fetch(path, { method });
        expect(response.status, `${method} ${path}`).toBe(404);
        expect(await response.json()).toEqual({ data: null, error: { message: "Not found" } });
      }
    }
  });

  it("answers 404 for a method a route does not have", async () => {
    const t = deployment();

    expect((await api(t, "/me/storage", { method: "DELETE" })).status).toBe(404);
  });
});

describe("account routes", () => {
  it("names the account and says whether it is an operator", async () => {
    const t = deployment();
    const ada = await signedIn(t, "ada@example.com");
    const bob = await signedIn(t, "bob@example.com", { verified: false });
    vi.stubEnv("ADMIN_USER_IDS", ` ${ada.userId} , someone-else`);
    // A server that sends email asks for a verified address before it takes uploads.
    for (const [name, value] of Object.entries(EMAIL_ENV)) vi.stubEnv(name, value);

    expect(await data(await ada.call("/me/entitlements"))).toMatchObject({
      userId: ada.userId,
      admin: true,
      features: { cloudUploads: true },
    });
    expect(await data(await bob.call("/me/entitlements"))).toMatchObject({
      userId: bob.userId,
      admin: false,
      features: { cloudUploads: false },
    });
  });

  it("hands a notice over once", async () => {
    const t = deployment();
    const ada = await signedIn(t, "ada@example.com");
    await t.mutation(internal.users.recordNotice, {
      userId: ada.userId,
      kind: "credential-dropped",
    });
    const take = () => ada.call("/me/notices/take", { method: "POST" }).then((r) => data(r));

    expect(await take()).toEqual({ credentialDropped: true });
    expect(await take()).toEqual({ credentialDropped: false });
  });

  it("does not report a notice that expired unread", async () => {
    const t = deployment();
    const ada = await signedIn(t, "ada@example.com");
    await t.run((ctx) =>
      ctx.db.insert("accountNotices", {
        userId: ada.userId,
        kind: "credential-dropped",
        createdAt: 0,
        expiresAt: Date.now() - 1,
      }),
    );

    const response = await ada.call("/me/notices/take", { method: "POST" });

    expect(await data(response)).toEqual({ credentialDropped: false });
  });

  it("refuses to set a password on an account that has one", async () => {
    const t = deployment();
    const ada = await signedIn(t, "ada@example.com");

    const response = await ada.browserCall("/me/password", {
      method: "POST",
      body: { newPassword: "another-long-password-2" },
    });

    expect(response.status).toBe(409);
    expect(await signInStatus(t, "ada@example.com", PASSWORD)).toBe(200);
  });

  it("adds a password to a Google-only account", async () => {
    const t = deployment();
    network.google = { sub: "g1", email: "gia@example.com", email_verified: true, name: "Gia" };
    const client = browser(t);
    await googleRoundTrip(client, { path: "/sign-in/social", body: { callbackURL: "/" } });
    expect(await userByEmail(t, "gia@example.com")).toBeTruthy();

    const response = await api(t, "/me/password", {
      method: "POST",
      body: { newPassword: "another-long-password-2" },
      headers: { cookie: client.cookie(), origin: "https://kaipu.test" },
    });

    expect(response.status).toBe(200);
    expect(await signInStatus(t, "gia@example.com", "another-long-password-2")).toBe(200);
  });

  it("publishes no decisions until ops saves a switch", async () => {
    const t = deployment();

    const response = await api(t, "/flags");

    expect(response.status).toBe(200);
    expect(await data(response)).toEqual({ available: true, flags: {} });
  });
});
