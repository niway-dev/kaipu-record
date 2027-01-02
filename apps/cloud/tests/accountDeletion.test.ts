import { describe, expect, it, vi } from "vitest";

import { internal } from "../convex/_generated/api";
import { data, signedIn } from "./apiClient";
import {
  browser,
  deployment,
  EMAIL_ENV,
  network,
  PASSWORD,
  sessionsOf,
  setupTestDeployment,
  signInStatus,
  userByEmail,
  type Deployment,
} from "./helpers";

setupTestDeployment(EMAIL_ENV);

const DAY = 24 * 60 * 60 * 1000;
const EMAIL = "ada@example.com";
const PATH = "/me/account-deletion";

/** Signs in again: a deletion request leaves no session behind. */
async function signBackIn(t: Deployment, ip: string) {
  const client = browser(t, ip);
  const response = await client.call("/sign-in/email", {
    body: { email: EMAIL, password: PASSWORD },
  });
  const authorization = `Bearer ${response.headers.get("set-auth-token")}`;
  return (path: string, method = "GET") =>
    t.fetch(`/api/v1${path}`, { method, headers: { authorization } });
}

const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

const deletions = (t: Deployment) => t.run((ctx) => ctx.db.query("accountDeletions").collect());

async function requested(t: Deployment) {
  const user = await signedIn(t, EMAIL);
  network.emails = [];
  const response = await user.call(PATH, { method: "POST" });
  return { user, response };
}

describe("asking for deletion", () => {
  it("schedules it seven days out, signs out everywhere and sends one email", async () => {
    const t = deployment();
    const { user, response } = await requested(t);

    expect(response.status).toBe(200);
    const status = await data(response);
    expect(status.status).toBe("scheduled");
    expect(Date.parse(status.scheduledAt) - Date.parse(status.requestedAt)).toBe(7 * DAY);
    expect(await sessionsOf(t, user.userId)).toHaveLength(0);
    expect((await user.call(PATH)).status).toBe(401);
    expect(network.emails).toHaveLength(1);
    expect(network.emails[0]).toMatchObject({ to: EMAIL });
    expect(network.emails[0]!.subject).toContain("will be deleted on");
    expect(network.emails[0]!.text).toContain("/auth/login?redirect=%2Faccount");
  });

  it("needs a sign-in from the last 24 hours", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const t = deployment();
    const user = await signedIn(t, EMAIL);
    later(DAY + 1);

    const response = await user.call(PATH, { method: "POST" });

    expect(response.status).toBe(403);
    expect((await response.json()) as object).toMatchObject({
      data: { kind: "session-not-fresh" },
    });
    expect(await deletions(t)).toHaveLength(0);
    vi.useRealTimers();
  });

  it("keeps the first date and sends no second email when asked again", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const t = deployment();
    const { response } = await requested(t);
    const first = await data(response);
    later(DAY);

    const call = await signBackIn(t, "198.51.100.1");
    const second = await data(await call(PATH, "POST"));

    expect(second.scheduledAt).toBe(first.scheduledAt);
    expect(network.emails).toHaveLength(1);
    vi.useRealTimers();
  });
});

describe("during the grace period", () => {
  it("allows signing in, refuses the rest and can be restored", async () => {
    const t = deployment();
    await requested(t);
    const call = await signBackIn(t, "198.51.100.2");

    for (const path of ["/me/entitlements", "/me/storage", "/assets"]) {
      const refused = await call(path);
      expect(refused.status, path).toBe(403);
      expect((await refused.json()) as object).toMatchObject({
        data: { kind: "account-deletion-scheduled" },
      });
    }
    expect(await data(await call(PATH))).toMatchObject({ status: "scheduled" });

    expect(await data(await call(`${PATH}/restore`, "POST"))).toEqual({ status: "active" });

    expect((await call("/me/entitlements")).status).toBe(200);
    expect(await deletions(t)).toHaveLength(0);
  });
});

describe("the hourly job", () => {
  const run = (t: Deployment) => t.action(internal.accountDeletion.finalizeDue, {});

  it("leaves an account alone until its date", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const t = deployment();
    const { user } = await requested(t);
    later(7 * DAY - 1000);

    await run(t);

    expect((await userByEmail(t, EMAIL))._id).toBe(user.userId);
    vi.useRealTimers();
  });

  it("deletes a due account, queues the storage purge and sends the last email", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const t = deployment();
    const { user } = await requested(t);
    network.emails = [];
    later(7 * DAY + 1000);

    network.logs = [];
    await run(t);

    expect(await signInStatus(t, EMAIL)).toBe(401);
    expect(await deletions(t)).toHaveLength(0);
    expect(await t.run((ctx) => ctx.db.query("cloudPurge").collect())).toMatchObject([
      { userId: user.userId },
    ]);
    expect(network.emails).toMatchObject([
      { to: EMAIL, subject: "Your Kaipu account was deleted" },
    ]);
    vi.useRealTimers();
  });

  it("requeues a due account behind the others, and leaves a new schedule alone", async () => {
    const t = deployment();
    const later = Date.now() + 7 * DAY;
    for (const [userId, scheduledAt] of [
      ["stuck", 1],
      ["waiting", 2],
      ["rescheduled", later],
    ] as const) {
      await t.run((ctx) =>
        ctx.db.insert("accountDeletions", { userId, requestedAt: 0, scheduledAt, locale: "en" }),
      );
    }

    await t.mutation(internal.accountDeletion.requeue, { userId: "stuck" });
    await t.mutation(internal.accountDeletion.requeue, { userId: "rescheduled" });

    const due = await t.query(internal.accountDeletion.listDue, {});
    expect(due).toEqual(["waiting", "stuck"]);
    expect((await deletions(t)).find((d) => d.userId === "rescheduled")!.scheduledAt).toBe(later);
  });

  it("keeps a block on the email of an account that deleted itself", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const t = deployment();
    await requested(t);
    await t.run((ctx) =>
      ctx.db.insert("accessRules", {
        email: EMAIL,
        kind: "blocked",
        reason: "Spam",
        createdAt: 1,
      }),
    );
    later(7 * DAY + 1000);

    await run(t);

    expect(await t.run((ctx) => ctx.db.query("accessRules").collect())).toMatchObject([
      { email: EMAIL, kind: "blocked", reason: "Spam" },
    ]);
    vi.useRealTimers();
  });
});
