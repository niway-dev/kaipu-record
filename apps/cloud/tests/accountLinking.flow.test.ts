/**
 * Linking flows through the real app. Ported from
 * `apps/server-hono/src/lib/account-linking.flow.test.ts`. It pins Better Auth's internal
 * ordering (link → our hook → emailVerified → createSession) and how a throw in the hook
 * surfaces, so an upgrade that changes either breaks here.
 */
import { describe, expect, it, vi } from "vitest";

import { authComponent, createAuth } from "../convex/auth";
import {
  accountsOf,
  authRows,
  browser,
  deployment,
  events,
  fakeIdToken,
  googleRoundTrip,
  GOOGLE_ENV,
  network,
  PASSWORD,
  sessionsOf,
  setEmailVerified,
  signInStatus,
  signUp,
  setupTestDeployment,
  userByEmail,
  type Browser,
  type Deployment,
} from "./helpers";

setupTestDeployment(GOOGLE_ENV);

const providers = async (t: Deployment, userId: string) =>
  (await accountsOf(t, userId)).map((row) => row.providerId).sort();

const googleIds = async (t: Deployment, userId: string) =>
  (await accountsOf(t, userId)).map((row) => row.accountId);

const signInWithGoogle = (client: Browser) =>
  googleRoundTrip(client, {
    path: "/sign-in/social",
    body: { callbackURL: "/dashboard", errorCallbackURL: "/auth/login" },
  });

const notices = (t: Deployment) => t.run((ctx) => ctx.db.query("accountNotices").collect());

describe("Continue with Google — implicit sign-in", () => {
  it("new email: creates a verified user with one google account", async () => {
    const t = deployment();
    network.google = { sub: "g-new", email: "new@example.com", email_verified: true, name: "New" };

    const response = await signInWithGoogle(browser(t));

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/dashboard");
    const user = await userByEmail(t, "new@example.com");
    expect(user.emailVerified).toBe(true);
    expect(await providers(t, user._id)).toEqual(["google"]);
    expect(await sessionsOf(t, user._id)).toHaveLength(1);
  });

  it("asks Google for the account chooser", async () => {
    const response = await browser(deployment()).call("/sign-in/social", {
      body: { provider: "google", callbackURL: "/" },
    });
    const { url } = (await response.json()) as { url: string };
    expect(new URL(url).searchParams.get("prompt")).toBe("select_account");
    expect(new URL(url).searchParams.get("redirect_uri")).toBe(
      "https://kaipu.test/api/auth/callback/google",
    );
  });

  it("stores Google's tokens encrypted, never as received", async () => {
    const t = deployment();
    await signInWithGoogle(browser(t));
    const [google] = await authRows(t, "account");
    expect(google!.accessToken).toBeTruthy();
    expect(google!.accessToken).not.toBe("fake-access-token");
  });

  it("verified email+password account: links, password and old sessions keep working", async () => {
    const t = deployment();
    const email = "verified@example.com";
    const old = browser(t);
    await signUp(old, email);
    await setEmailVerified(t, (await userByEmail(t, email))._id, true);
    network.google = { sub: "g-ver", email, email_verified: true, name: "Google Name" };

    const response = await signInWithGoogle(browser(t));

    expect(response.headers.get("location")).toBe("/dashboard");
    const user = await userByEmail(t, email);
    expect(await providers(t, user._id)).toEqual(["credential", "google"]);
    expect(await sessionsOf(t, user._id)).toHaveLength(2);
    expect(await signInStatus(t, email)).toBe(200);
    // Linking never overwrites the profile.
    expect(user.name).toBe("First Registrant");
    expect(await (await old.call("/get-session")).json()).not.toBeNull();
    expect(await notices(t)).toHaveLength(0);
  });

  it("UNVERIFIED email+password account: drops the password, revokes old sessions, keeps the new one", async () => {
    const t = deployment();
    const email = "victim@example.com";
    await signUp(browser(t), email);
    const user = await userByEmail(t, email);
    const before = (await sessionsOf(t, user._id)).map((row) => row._id);
    expect(before).toHaveLength(1);
    network.google = { sub: "g-victim", email, email_verified: true, name: "Real Owner" };

    const owner = browser(t);
    const response = await signInWithGoogle(owner);

    expect(response.headers.get("location")).toBe("/dashboard");
    expect(await providers(t, user._id)).toEqual(["google"]);
    expect((await userByEmail(t, email)).emailVerified).toBe(true);
    const after = (await sessionsOf(t, user._id)).map((row) => row._id);
    expect(after).toHaveLength(1);
    expect(after).not.toContain(before[0]);
    const session = (await (await owner.call("/get-session")).json()) as { user: { id: string } };
    expect(session.user.id).toBe(user._id);
    expect(await signInStatus(t, email)).toBe(401);
    expect(await notices(t)).toMatchObject([{ userId: user._id, kind: "credential-dropped" }]);
    const event = events().find((e) => e.name === "auth.link.unverified_credential_dropped");
    expect(event).toMatchObject({ userId: user._id });
    expect(Object.keys(event!).sort()).toEqual(["name", "ts", "userId"]);
  });

  it("a Google account the squatter linked while unverified is dropped with the password", async () => {
    const t = deployment();
    const email = "victim@example.com";
    const squatter = browser(t);
    await signUp(squatter, email);
    const squatterGoogle = {
      sub: "g-squatter",
      email: "squatter@example.com",
      email_verified: true,
      name: "S",
    };
    network.google = squatterGoogle;
    await googleRoundTrip(squatter, { path: "/link-social", body: { callbackURL: "/profile" } });
    const user = await userByEmail(t, email);
    expect(await providers(t, user._id)).toEqual(["credential", "google"]);

    network.google = { sub: "g-owner", email, email_verified: true, name: "Real Owner" };
    const response = await signInWithGoogle(browser(t));

    expect(response.headers.get("location")).toBe("/dashboard");
    expect(await googleIds(t, user._id)).toEqual(["g-owner"]);
    // The squatter's Google account now lands in a fresh user, not in the owner's.
    network.google = squatterGoogle;
    await signInWithGoogle(browser(t));
    expect((await userByEmail(t, "squatter@example.com"))._id).not.toBe(user._id);
  });

  it("a link the squatter started before the claim cannot be finished after it", async () => {
    const t = deployment();
    const email = "pending@example.com";
    const squatter = browser(t);
    await signUp(squatter, email);
    const user = await userByEmail(t, email);
    const begin = await squatter.call("/link-social", {
      body: { provider: "google", callbackURL: "/", errorCallbackURL: "/auth/login" },
    });
    const state = new URL(((await begin.json()) as { url: string }).url).searchParams.get("state");

    network.google = { sub: "g-real", email, email_verified: true, name: "Real Owner" };
    await signInWithGoogle(browser(t));

    network.google = { sub: "g-late", email: "late@example.com", email_verified: true, name: "S" };
    await squatter.call(`/callback/google?code=fake-code&state=${state}`, { origin: null });

    expect(await googleIds(t, user._id)).toEqual(["g-real"]);
  });

  it("if the cleanup fails, the sign-in fails and nothing is linked (fails closed)", async () => {
    const t = deployment();
    const email = "flaky@example.com";
    await signUp(browser(t), email);
    const user = await userByEmail(t, email);
    expect(await sessionsOf(t, user._id)).toHaveLength(1);
    network.google = { sub: "g-flaky", email, email_verified: true, name: "Owner" };

    // Fault injection: deleting an account row fails half-way through the cleanup.
    const original = authComponent.adapter.bind(authComponent);
    vi.spyOn(authComponent, "adapter").mockImplementation((ctx) => {
      const factory = original(ctx);
      return (options) => {
        const adapter = factory(options);
        return {
          ...adapter,
          delete: async (args) => {
            if (args.model === "account") throw new Error("simulated database failure");
            await adapter.delete(args);
          },
        };
      };
    });

    const response = await signInWithGoogle(browser(t));

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/auth/login?error=unable_to_link_account");
    expect(await providers(t, user._id)).toEqual(["credential"]);
    expect((await userByEmail(t, email)).emailVerified).toBe(false);
    // Sessions are revoked before the rows that mark the cleanup as pending are removed.
    expect(await sessionsOf(t, user._id)).toHaveLength(0);
    expect(await notices(t)).toHaveLength(0);
  });

  it("Google email not verified + existing user: refused, no account row", async () => {
    const t = deployment();
    const email = "unproven@example.com";
    await signUp(browser(t), email);
    network.google = { sub: "g-unproven", email, email_verified: false, name: "Someone" };

    const response = await signInWithGoogle(browser(t));

    expect(response.headers.get("location")).toBe("/auth/login?error=account_not_linked");
    expect(await providers(t, (await userByEmail(t, email))._id)).toEqual(["credential"]);
    expect(await signInStatus(t, email)).toBe(200);
  });

  it("the cancelled consent screen comes back as access_denied on the error URL", async () => {
    const client = browser(deployment());
    const begin = await client.call("/sign-in/social", {
      body: { provider: "google", callbackURL: "/dashboard", errorCallbackURL: "/auth/login" },
    });
    const state = new URL(((await begin.json()) as { url: string }).url).searchParams.get("state");
    const response = await client.call(`/callback/google?error=access_denied&state=${state}`, {
      origin: null,
    });
    expect(response.headers.get("location")).toBe("/auth/login?error=access_denied");
  });

  it("the id-token sign-in path is closed", async () => {
    const response = await browser(deployment()).call("/sign-in/social", {
      body: { provider: "google", idToken: { token: "a.b.c" } },
    });
    expect(response.status).toBe(404);
  });
});

describe("Sign-in methods — manual link, unlink, set password", () => {
  async function signedIn(t: Deployment, email: string, verified: boolean) {
    const client = browser(t);
    await signUp(client, email);
    await setEmailVerified(t, (await userByEmail(t, email))._id, verified);
    return client;
  }

  const link = (client: Browser) =>
    googleRoundTrip(client, {
      path: "/link-social",
      body: { callbackURL: "/profile", errorCallbackURL: "/profile" },
    });

  it("/link-social takes no id-token from the client", async () => {
    const t = deployment();
    const email = "owner@example.com";
    const client = await signedIn(t, email, false);
    const token = fakeIdToken({ sub: "g-forged", email, email_verified: true });

    const response = await client.call("/link-social", {
      body: { provider: "google", idToken: { token } },
    });

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "ID_TOKEN_NOT_SUPPORTED" });
    const user = await userByEmail(t, email);
    expect(await providers(t, user._id)).toEqual(["credential"]);
    expect(user.emailVerified).toBe(false);
  });

  it("links a Google account with a different email and keeps the password", async () => {
    const t = deployment();
    const email = "owner@example.com";
    const client = await signedIn(t, email, false);
    network.google = {
      sub: "g-work",
      email: "work@example.com",
      email_verified: true,
      name: "Work",
    };

    const response = await link(client);

    expect(response.headers.get("location")).toBe("/profile");
    const user = await userByEmail(t, email);
    expect(await providers(t, user._id)).toEqual(["credential", "google"]);
    expect(user.emailVerified).toBe(false);
    expect(await sessionsOf(t, user._id)).toHaveLength(1);
  });

  it("same verified email by a signed-in unverified user: verifies, keeps the password", async () => {
    const t = deployment();
    const email = "same@example.com";
    const client = await signedIn(t, email, false);
    network.google = { sub: "g-same", email, email_verified: true, name: "Same" };

    await link(client);

    const user = await userByEmail(t, email);
    expect(user.emailVerified).toBe(true);
    expect(await providers(t, user._id)).toEqual(["credential", "google"]);
    expect(await signInStatus(t, email)).toBe(200);
    expect(await (await client.call("/get-session")).json()).not.toBeNull();
  });

  it("a Google account already linked to another user is refused", async () => {
    const t = deployment();
    network.google = {
      sub: "g-taken",
      email: "taken@example.com",
      email_verified: true,
      name: "T",
    };
    await signInWithGoogle(browser(t));
    const client = await signedIn(t, "other@example.com", true);

    const response = await link(client);

    expect(response.headers.get("location")).toBe(
      "/profile?error=account_already_linked_to_different_user",
    );
    expect(await providers(t, (await userByEmail(t, "other@example.com"))._id)).toEqual([
      "credential",
    ]);
  });

  it("unlinking the last sign-in method is refused; unlinking Google with a password left works", async () => {
    const t = deployment();
    network.google = { sub: "g-only", email: "only@example.com", email_verified: true, name: "O" };
    const googleOnly = browser(t);
    await signInWithGoogle(googleOnly);
    const onlyUser = await userByEmail(t, "only@example.com");
    const [onlyAccount] = await accountsOf(t, onlyUser._id);
    const refused = await googleOnly.call("/unlink-account", {
      body: { accountId: onlyAccount!._id },
    });
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as { code: string }).code).toBe("FAILED_TO_UNLINK_LAST_ACCOUNT");

    const email = "both@example.com";
    const client = await signedIn(t, email, true);
    network.google = { sub: "g-both", email, email_verified: true, name: "Both" };
    await link(client);
    const user = await userByEmail(t, email);
    const google = (await accountsOf(t, user._id)).find((row) => row.providerId === "google")!;
    const ok = await client.call("/unlink-account", { body: { accountId: google._id } });
    expect(ok.status).toBe(200);
    expect(await providers(t, user._id)).toEqual(["credential"]);
  });

  it("a Google-only user sets a password, stays signed in, then signs in with it; a second time fails", async () => {
    const t = deployment();
    const email = "gonly@example.com";
    network.google = { sub: "g-gonly", email, email_verified: true, name: "G" };
    const client = browser(t);
    await signInWithGoogle(client);
    const headers = new Headers({ cookie: client.cookie() });
    const setPassword = (newPassword: string) =>
      t.run(async (ctx) => {
        await createAuth(ctx).api.setPassword({ body: { newPassword }, headers });
      });

    await setPassword(PASSWORD);

    const user = await userByEmail(t, email);
    expect(await providers(t, user._id)).toEqual(["credential", "google"]);
    expect(await (await client.call("/get-session")).json()).not.toBeNull();
    expect(await signInStatus(t, email)).toBe(200);
    await expect(setPassword("another-password-1")).rejects.toThrow(/password/i);
  });
});
