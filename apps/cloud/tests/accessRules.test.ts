/** The access rules behind invitations and blocking, and what blocking does to a real account. */
import { describe, expect, it, vi } from "vitest";

import { components, internal } from "../convex/_generated/api";
import { authComponent, createAuth } from "../convex/auth";
import {
  authRows,
  bearerSession,
  browser,
  deployment,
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
  type Deployment,
} from "./helpers";

setupTestDeployment(GOOGLE_ENV);

const EMAIL = "ada@example.com";

const invite = (t: Deployment, emails: string[]) =>
  t.mutation(internal.accessRules.invite, { emails });

const rules = (t: Deployment) => t.run((ctx) => ctx.db.query("accessRules").collect());

const ruleFor = (t: Deployment, email: string) => t.query(internal.accessRules.ruleFor, { email });

async function blockByEmail(t: Deployment, email: string) {
  const user = await userByEmail(t, email);
  return await t.mutation(internal.accessRules.block, { userId: user._id as string });
}

async function addExtraSessions(t: Deployment, userId: string, count: number) {
  const now = Date.now();
  await t.run(async (ctx) => {
    for (let i = 0; i < count; i++) {
      await ctx.runMutation(components.betterAuth.adapter.create, {
        input: {
          model: "session",
          data: {
            userId,
            token: `extra-session-${i}-${userId}`,
            expiresAt: now + 7 * 24 * 60 * 60 * 1000,
            createdAt: now,
            updatedAt: now,
          },
        },
      });
    }
  });
}

function seedAsset(t: Deployment, userId: string) {
  return t.run((ctx) =>
    ctx.db.insert("cloudAssets", {
      userId,
      assetId: "asset-1",
      kind: "recording",
      title: "Kept recording",
      hasCurrentRevision: false,
      durationSeconds: 12,
      autoUploadExcluded: false,
      createdAt: 1,
      updatedAt: 1,
    }),
  );
}

describe("accessRules functions", () => {
  it("invites normalized addresses idempotently, refusing invalid ones and long batches", async () => {
    const t = deployment();

    expect(await invite(t, [" Adam@Example.com ", "adam@example.com"])).toEqual({
      results: [{ email: "adam@example.com", result: "invited" }],
    });
    expect(await invite(t, ["adam@example.com"])).toEqual({
      results: [{ email: "adam@example.com", result: "already_invited" }],
    });
    expect(await ruleFor(t, "ADAM@example.com")).toBe("invited");
    expect(await ruleFor(t, "nobody@example.com")).toBeNull();

    await expect(invite(t, [])).rejects.toThrow();
    await expect(
      invite(
        t,
        Array.from({ length: 51 }, (_, i) => `person-${i}@example.com`),
      ),
    ).rejects.toThrow();
    await expect(invite(t, ["not-an-email"])).rejects.toThrow();
  });

  it("invite reports accounts and never turns a blocked row into an invitation", async () => {
    const t = deployment();
    await signUp(browser(t), "member@example.com");
    await signUp(browser(t), "blocked@example.com");
    await blockByEmail(t, "blocked@example.com");

    expect(await invite(t, ["member@example.com", "blocked@example.com"])).toEqual({
      results: [
        { email: "member@example.com", result: "has_account" },
        { email: "blocked@example.com", result: "blocked" },
      ],
    });
    expect(await ruleFor(t, "blocked@example.com")).toBe("blocked");
  });

  it("unblock deletes only a block, never an invitation, and ignores unknown accounts", async () => {
    const t = deployment();
    await signUp(browser(t), "member@example.com");
    const user = await userByEmail(t, "member@example.com");
    await t.run((ctx) =>
      ctx.db.insert("accessRules", {
        email: "member@example.com",
        kind: "invited",
        createdAt: 1,
      }),
    );

    expect(await t.mutation(internal.accessRules.unblock, { userId: user._id as string })).toEqual({
      found: true,
    });
    expect(await ruleFor(t, "member@example.com")).toBe("invited");
    expect(await t.mutation(internal.accessRules.unblock, { userId: "not-a-user" })).toEqual({
      found: false,
    });
  });

  it("block refuses an unknown account and changes nothing", async () => {
    const t = deployment();

    expect(await t.mutation(internal.accessRules.block, { userId: "not-a-user" })).toEqual({
      found: false,
    });
    expect(await rules(t)).toEqual([]);
  });

  it("block turns an existing invitation row into blocked without duplicating it", async () => {
    const t = deployment();
    await signUp(browser(t), "member@example.com");
    const user = await userByEmail(t, "member@example.com");
    await t.run((ctx) =>
      ctx.db.insert("accessRules", {
        email: "member@example.com",
        kind: "invited",
        createdAt: 1,
      }),
    );

    expect(await t.mutation(internal.accessRules.block, { userId: user._id as string })).toEqual({
      found: true,
    });

    const rows = await rules(t);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ email: "member@example.com", kind: "blocked" });
  });

  it("moves invitations written before Admin Kit's, a batch at a time, and honors them until then", async () => {
    vi.useFakeTimers();
    const t = deployment();
    await invite(t, ["both@example.com"]);
    await signUp(browser(t), "both@example.com");
    await signUp(browser(t), "blocked@example.com");
    await blockByEmail(t, "blocked@example.com");
    await t.run(async (ctx) => {
      for (let i = 0; i < 100; i++) {
        await ctx.db.insert("accessRules", {
          email: `old${i}@example.com`,
          kind: "invited",
          createdAt: 1000 + i,
        });
      }
      await ctx.db.insert("accessRules", {
        email: "both@example.com",
        kind: "invited",
        createdAt: 5000,
      });
    });
    expect(await ruleFor(t, "old7@example.com")).toBe("invited");
    const invitationsOf = (email: string) =>
      t.run((ctx) =>
        ctx.runQuery(components.adminKit.store.read, {
          op: "findMany",
          model: "peopleInvitation",
          query: { where: [{ field: "email", value: email }] },
        }),
      );
    const accepted = await invitationsOf("both@example.com");
    expect(accepted).toMatchObject([{ status: "accepted" }]);

    expect(await t.mutation(internal.accessRules.moveInvitations, {})).toEqual({ moved: 100 });
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(await rules(t)).toMatchObject([{ email: "blocked@example.com", kind: "blocked" }]);
    expect(await ruleFor(t, "old7@example.com")).toBe("invited");
    expect(await invitationsOf("old7@example.com")).toMatchObject([
      { status: "pending", createdAt: { __adminKitDate: 1007 } },
    ]);
    // The address already had a row, which keeps its history.
    expect(await ruleFor(t, "both@example.com")).toBeNull();
    expect(await invitationsOf("both@example.com")).toEqual(accepted);
    expect(await t.mutation(internal.accessRules.moveInvitations, {})).toEqual({ moved: 0 });
    vi.useRealTimers();
  });

  it("hasAnyone is true with a pending invitation or an account, and false on a fresh server", async () => {
    const fresh = deployment();
    expect(await fresh.query(internal.accessRules.hasAnyone, {})).toBe(false);

    await invite(fresh, ["pending@example.com"]);
    expect(await fresh.query(internal.accessRules.hasAnyone, {})).toBe(true);

    const withAccount = deployment();
    await signUp(browser(withAccount), "member@example.com");
    expect(await withAccount.query(internal.accessRules.hasAnyone, {})).toBe(true);
  });
});

describe("blocking an account", () => {
  it("ends every session across pages, refuses email and Google sign-in, keeps data, and unblock restores it", async () => {
    const t = deployment();
    const web = browser(t);
    await signUp(web, EMAIL);
    const user = await userByEmail(t, EMAIL);
    const userId = user._id as string;
    await setEmailVerified(t, userId, true);
    network.google = { sub: "g-ada", email: EMAIL, email_verified: true, name: "Ada" };
    const linked = await googleRoundTrip(browser(t), {
      path: "/sign-in/social",
      body: { callbackURL: "/dashboard", errorCallbackURL: "/auth/login" },
    });
    expect(linked.headers.get("location")).toBe("/dashboard");

    const bearerClient = browser(t, "198.51.100.11");
    const signIn = await bearerClient.call("/sign-in/email", {
      body: { email: EMAIL, password: PASSWORD },
    });
    expect(signIn.status).toBe(200);
    const token = signIn.headers.get("set-auth-token")!;
    expect((await bearerSession(t, token))?.user.email).toBe(EMAIL);
    expect(await (await web.call("/get-session")).json()).not.toBeNull();

    await addExtraSessions(t, userId, 120);
    expect((await sessionsOf(t, userId)).length).toBeGreaterThan(100);
    await seedAsset(t, userId);

    expect(await t.mutation(internal.accessRules.block, { userId })).toEqual({ found: true });

    expect(await sessionsOf(t, userId)).toEqual([]);
    expect(await (await web.call("/get-session")).json()).toBeNull();
    expect(await bearerSession(t, token)).toBeNull();

    // A blocked account has no session, so it cannot delete itself and clear its rule.
    const selfDelete = await web.call("/delete-user", { body: {} });
    expect(selfDelete.status).toBe(401);
    expect(await ruleFor(t, EMAIL)).toBe("blocked");

    const refused = await browser(t, "198.51.100.12").call("/sign-in/email", {
      body: { email: EMAIL, password: PASSWORD },
    });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({ code: "ACCOUNT_BLOCKED" });

    // Only the account's owner, who knows the password, learns it is blocked.
    const wrongPassword = await browser(t, "198.51.100.15").call("/sign-in/email", {
      body: { email: EMAIL, password: "not-the-password-1" },
    });
    expect(wrongPassword.status).toBe(401);
    expect(await wrongPassword.json()).not.toMatchObject({ code: "ACCOUNT_BLOCKED" });

    network.google = { sub: "g-ada", email: EMAIL, email_verified: true, name: "Ada" };
    const callback = await googleRoundTrip(browser(t, "198.51.100.13"), {
      path: "/sign-in/social",
      body: { callbackURL: "/dashboard", errorCallbackURL: "/auth/login" },
    });
    expect(callback.status).toBe(302);
    const location = new URL(callback.headers.get("location")!, "https://kaipu.test");
    expect(location.pathname).toBe("/auth/login");
    expect(location.searchParams.get("error")).toBe("ACCOUNT_BLOCKED");
    expect(await sessionsOf(t, userId)).toEqual([]);

    const assets = await t.run((ctx) => ctx.db.query("cloudAssets").collect());
    expect(assets).toMatchObject([{ userId, assetId: "asset-1", title: "Kept recording" }]);

    expect(await t.mutation(internal.accessRules.unblock, { userId })).toEqual({ found: true });
    expect(await ruleFor(t, EMAIL)).toBeNull();
    expect(await signInStatus(t, EMAIL)).toBe(200);

    network.google = { sub: "g-ada", email: EMAIL, email_verified: true, name: "Ada" };
    const restored = await googleRoundTrip(browser(t, "198.51.100.14"), {
      path: "/sign-in/social",
      body: { callbackURL: "/dashboard", errorCallbackURL: "/auth/login" },
    });
    expect(restored.headers.get("location")).toBe("/dashboard");
    expect(await t.run((ctx) => ctx.db.query("cloudAssets").collect())).toHaveLength(1);
    expect(await authRows(t, "account")).toHaveLength(2);
  });

  it("removes the rule when the user is deleted, including a blocked account", async () => {
    const t = deployment();
    await signUp(browser(t), EMAIL);
    const user = await userByEmail(t, EMAIL);
    const userId = user._id as string;
    await t.mutation(internal.accessRules.block, { userId });
    expect(await ruleFor(t, EMAIL)).toBe("blocked");

    await t.run(async (ctx) => {
      const context = await createAuth(ctx).$context;
      await context.internalAdapter.deleteUser(userId);
    });

    expect(await ruleFor(t, EMAIL)).toBeNull();
    expect(await rules(t)).toEqual([]);
  });

  it("aborts a session whose account is blocked between the check and the insert", async () => {
    const t = deployment();
    await signUp(browser(t), EMAIL);
    const user = await userByEmail(t, EMAIL);
    const userId = user._id as string;
    let raced = false;
    const original = authComponent.adapter.bind(authComponent);
    vi.spyOn(authComponent, "adapter").mockImplementation((ctx) => {
      const factory = original(ctx);
      return (options) => {
        const adapter = factory(options);
        return {
          ...adapter,
          create: async (args) => {
            if (args.model === "session" && !raced) {
              raced = true;
              const runMutation = (
                ctx as unknown as {
                  runMutation: (
                    reference: typeof internal.accessRules.block,
                    args: { userId: string },
                  ) => Promise<unknown>;
                }
              ).runMutation;
              await runMutation(internal.accessRules.block, { userId });
            }
            return adapter.create(args);
          },
        };
      };
    });

    const response = await browser(t, "198.51.100.40").call("/sign-in/email", {
      body: { email: EMAIL, password: PASSWORD },
    });

    expect(raced).toBe(true);
    expect(response.ok).toBe(false);
    expect(await sessionsOf(t, userId)).toEqual([]);
  });

  it("fails closed when a session's user has no email", async () => {
    const t = deployment();
    const readError = (error: unknown) => (error as { body?: { code?: string } }).body?.code;
    const attempt = (userId: string) =>
      t.run(async (ctx) => {
        const context = await createAuth(ctx).$context;
        try {
          await context.internalAdapter.createSession(userId);
          return null;
        } catch (error) {
          return readError(error);
        }
      });

    expect(await attempt("missing-user")).toBe("ACCOUNT_BLOCKED");

    const blank = await t.run(async (ctx) => {
      return (await ctx.runMutation(components.betterAuth.adapter.create, {
        input: {
          model: "user",
          data: {
            email: "",
            name: "No Email",
            emailVerified: true,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          },
        },
      })) as { _id: string };
    });
    expect(await attempt(blank._id)).toBe("ACCOUNT_BLOCKED");
    expect(await authRows(t, "session")).toEqual([]);
  });
});
