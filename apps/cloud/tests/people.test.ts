/** `/api/admin-kit/people/*`: Admin Kit's People add-on over Kaipu's accounts, blocks and sessions. */
import { PLANS } from "@kaipu/domain/constants";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { components, internal } from "../convex/_generated/api";
import { deviceLabel, SCAN_DEADLINE_MS, SCAN_PAGE_SIZE } from "../convex/lib/peopleDirectory";
import { signedIn } from "./apiClient";
import {
  browser,
  deployment,
  network,
  PASSWORD,
  sessionsOf,
  setupTestDeployment,
  signInStatus,
  SITE,
  type Deployment,
} from "./helpers";

setupTestDeployment();

const SECRET = "ops-secret-ops-secret-ops-secret-01";

beforeEach(() => {
  vi.stubEnv("OPS_API_SECRET", SECRET);
});

function request(t: Deployment, path: string, body?: object, authorization = `Bearer ${SECRET}`) {
  return t.fetch(`/api/admin-kit/people${path}`, {
    method: body ? "POST" : "GET",
    headers: { authorization, ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

async function ok<T = any>(t: Deployment, path: string, body?: object): Promise<T> {
  const response = await request(t, path, body);
  expect(response.status, `${path} ${await response.clone().text()}`).toBe(200);
  return (await response.json()) as T;
}

interface Listed {
  users: { id: string; email: string; status: string; banReason: string | null; meta: unknown }[];
  nextCursor?: string | null;
}

const list = (t: Deployment, query: Record<string, string> = {}) =>
  ok<Listed>(t, `/list?${new URLSearchParams(query)}`);

const emailsOf = (page: Listed) => page.users.map((user) => user.email);

async function seed(t: Deployment, people: [email: string, name: string][]) {
  return t.run(async (ctx) => {
    const ids: string[] = [];
    for (const [email, name] of people) {
      const now = Date.now();
      const user = (await ctx.runMutation(components.betterAuth.adapter.create, {
        input: {
          model: "user",
          data: { email, name, emailVerified: true, createdAt: now, updatedAt: now },
        },
      })) as { _id: string };
      ids.push(user._id);
    }
    return ids;
  });
}

const PEOPLE: [string, string][] = [
  ["bea@example.com", "Bea Ríos"],
  ["ana@example.com", "Ana Torres"],
  ["carl@other.test", "Carlos 100% Real"],
  ["dee_dee@other.test", "Dee"],
  ["deexdee@other.test", "Not Dee"],
];

const block = (t: Deployment, userId: string, reason?: string) =>
  ok(t, "/set-status", { userId, status: "blocked", ...(reason ? { reason } : {}) });

describe("who may call", () => {
  it("refuses every route without the operator's token", async () => {
    const t = deployment();
    const paths: [string, object?][] = [
      ["/config"],
      ["/list"],
      ["/profile?userId=x"],
      ["/invitations"],
      ["/sessions?userId=x"],
      ["/set-status", { userId: "x", status: "blocked" }],
      ["/invitations/create", { emails: ["new@example.com"] }],
      ["/invitations/revoke", { ids: ["x"] }],
      ["/sessions/revoke", { userId: "x", sessionId: "y" }],
      ["/sessions/revoke-all", { userId: "x" }],
      ["/tags"],
      ["/tags/create", { name: "x" }],
      ["/segments"],
      ["/notes?userId=x"],
      ["/notes/create", { userId: "x", body: "y" }],
      ["/account?userId=x"],
      ["/export", { userId: "x" }],
      ["/export/download", { token: "x" }],
      ["/deletions"],
      ["/delete", { userId: "x", email: "y" }],
    ];
    for (const [path, body] of paths) {
      expect((await request(t, path, body, "Bearer wrong")).status, path).toBe(401);
    }
  });
});

describe("the list of accounts", () => {
  it("reads the accounts by email, with their plan and storage and no picture", async () => {
    vi.stubEnv("PLANS_ENFORCED", "true");
    vi.stubEnv("STORAGE_QUOTA_ENFORCED", "true");
    const t = deployment();
    const [bea, ana] = await seed(t, PEOPLE);
    await t.mutation(internal.subscriptions.grantPlan, {
      userId: ana!,
      months: null,
      expectedUpdatedAt: null,
    });
    await t.run((ctx) =>
      ctx.db.insert("cloudStorageAccounts", {
        userId: bea!,
        usedBytes: 400,
        reservedBytes: 0,
        pendingUploads: 0,
        updatedAt: 1,
      }),
    );

    const page = await list(t, { limit: "2" });

    expect(page.users).toMatchObject([
      {
        id: ana,
        email: "ana@example.com",
        name: "Ana Torres",
        status: "active",
        meta: {
          subscription: { plan: "pro", provider: "manual", currentPeriodEnd: null, inForce: true },
          storage: { usedBytes: 0, capacityBytes: PLANS.pro.cloudStorageBytes },
        },
      },
      {
        id: bea,
        meta: {
          subscription: null,
          storage: { usedBytes: 400, capacityBytes: PLANS.free.cloudStorageBytes },
        },
      },
    ]);
    expect(page.users[0]).not.toHaveProperty("image");
    expect(page.nextCursor).toBe("bea@example.com");
  });

  it("walks every page once with the cursor, and ends", async () => {
    const t = deployment();
    await seed(t, PEOPLE);
    const seen: string[] = [];
    let cursor: string | null | undefined;
    do {
      const page = await list(t, { limit: "2", ...(cursor ? { cursor } : {}) });
      seen.push(...emailsOf(page));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toEqual(PEOPLE.map(([email]) => email).sort());
  });

  it("searches the middle of an email or a name, ignoring case and taking symbols as written", async () => {
    const t = deployment();
    await seed(t, PEOPLE);
    const search = async (text: string) => emailsOf(await list(t, { search: text }));

    expect(await search("XAMPLE.co")).toEqual(["ana@example.com", "bea@example.com"]);
    expect(await search("  torr ")).toEqual(["ana@example.com"]);
    expect(await search("RÍOS")).toEqual(["bea@example.com"]);
    expect(await search("0%")).toEqual(["carl@other.test"]);
    expect(await search("e_d")).toEqual(["dee_dee@other.test"]);
    expect(await search("nobody")).toEqual([]);
  });

  it("filters by status, with the search and across pages", async () => {
    const t = deployment();
    const [bea, , carl, dee] = await seed(t, PEOPLE);
    for (const id of [bea!, carl!, dee!]) await block(t, id);

    expect(emailsOf(await list(t, { status: "active" }))).toEqual([
      "ana@example.com",
      "deexdee@other.test",
    ]);
    const first = await list(t, { status: "blocked", limit: "2" });
    expect(emailsOf(first)).toEqual(["bea@example.com", "carl@other.test"]);
    const second = await list(t, { status: "blocked", limit: "2", cursor: first.nextCursor! });
    expect(emailsOf(second)).toEqual(["dee_dee@other.test"]);
    expect(second.nextCursor ?? null).toBeNull();
    expect(emailsOf(await list(t, { status: "blocked", search: "other" }))).toEqual([
      "carl@other.test",
      "dee_dee@other.test",
    ]);
    expect(emailsOf(await list(t, { status: "inactive" }))).toEqual([]);
  });

  it("stops a long search at the deadline and continues it from the cursor", async () => {
    const t = deployment();
    const filler = Array.from({ length: SCAN_PAGE_SIZE }, (_, i): [string, string] => [
      `a${String(i).padStart(4, "0")}@fill.test`,
      "Filler",
    ]);
    await seed(t, [["z@late.test", "Late"], ...filler]);
    // Every look at the clock finds another deadline gone by.
    let now = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => (now += SCAN_DEADLINE_MS));

    const first = await list(t, { search: "late" });
    expect(first.users).toEqual([]);
    expect(first.nextCursor).toBe(filler.at(-1)![0]);
    const rest = await list(t, { search: "late", cursor: first.nextCursor! });
    expect(emailsOf(rest)).toEqual(["z@late.test"]);

    // A partial count would read as the whole.
    expect((await ok(t, "/config")).counts).toMatchObject({ totalUsers: null, blockedUsers: null });
    clock.mockRestore();
    // Within the 5 s apps/ops waits.
    expect(SCAN_DEADLINE_MS).toBeLessThan(5_000);
  });
});

describe("what the panel is told", () => {
  it("counts accounts, offers no Inactive status, and names the sign-up page and mode", async () => {
    const t = deployment();
    const [bea] = await seed(t, PEOPLE);
    await block(t, bea!);

    vi.stubEnv("SIGNUP_MODE", "allowlist");
    const closed = await ok(t, "/config");
    expect(closed).toMatchObject({
      invitationsEnabled: true,
      invitationMode: "invite-only",
      signUpUrl: `${SITE}/auth/signup`,
      canSetStatus: true,
      canListSessions: true,
      canRevokeSession: true,
      canRevokeAllSessions: true,
      maxBatchSize: 50,
      actions: [],
      tagsEnabled: true,
      notesEnabled: true,
      canExport: true,
      canDelete: true,
    });
    expect(closed.counts).toMatchObject({
      totalUsers: 5,
      activeUsers: 4,
      inactiveUsers: null,
      blockedUsers: 1,
    });
    // Sign-up takes no code yet, so the panel must not hand any out.
    expect(closed).not.toHaveProperty("inviteCodesEnabled");

    vi.stubEnv("SIGNUP_MODE", "open");
    expect((await ok(t, "/config")).invitationMode).toBe("open");
  });
});

describe("blocking", () => {
  it("blocks with a reason, ends the sessions, and unblocks", async () => {
    const t = deployment();
    const ada = await signedIn(t, "ada@example.com");

    await block(t, ada.userId, "Shared the account");

    expect((await list(t)).users).toMatchObject([
      { email: "ada@example.com", status: "blocked", banReason: "Shared the account" },
    ]);
    expect(await sessionsOf(t, ada.userId)).toEqual([]);
    expect(await signInStatus(t, "ada@example.com")).toBe(403);

    await ok(t, "/set-status", { userId: ada.userId, status: "active" });
    expect((await list(t)).users).toMatchObject([{ status: "active", banReason: null }]);
    expect(await signInStatus(t, "ada@example.com")).toBe(200);
  });

  it("drops an old reason when blocked again without one", async () => {
    const t = deployment();
    const [bea] = await seed(t, PEOPLE);
    await block(t, bea!, "First");
    await block(t, bea!);
    expect((await list(t, { status: "blocked" })).users).toMatchObject([{ banReason: null }]);
  });

  it("refuses an unknown account and the status Kaipu does not have", async () => {
    const t = deployment();
    const [bea] = await seed(t, PEOPLE);
    const unknown = await request(t, "/set-status", { userId: "not-an-id", status: "blocked" });
    expect(unknown.status).toBe(404);
    const inactive = await request(t, "/set-status", { userId: bea!, status: "inactive" });
    expect(inactive.status).toBe(400);
    expect(emailsOf(await list(t, { status: "blocked" }))).toEqual([]);
  });
});

describe("invitations", () => {
  const create = (t: Deployment, ...emails: string[]) => ok(t, "/invitations/create", { emails });
  const ruleFor = (t: Deployment, email: string) =>
    t.query(internal.accessRules.ruleFor, { email });
  const signUpStatus = async (t: Deployment, email: string, ip: string) =>
    (
      await browser(t, ip).call("/sign-up/email", {
        body: { email, password: PASSWORD, name: "New" },
      })
    ).status;

  it("lets the invited address sign up once, and shows it accepted", async () => {
    vi.stubEnv("SIGNUP_MODE", "allowlist");
    const t = deployment();
    expect(await signUpStatus(t, "new@example.com", "198.51.100.1")).toBe(422);

    await create(t, " New@Example.com ");
    expect(await ok(t, "/invitations?status=pending")).toMatchObject({
      invitations: [{ email: "new@example.com", status: "pending" }],
    });
    expect(await signUpStatus(t, "new@example.com", "198.51.100.2")).toBe(200);

    expect(await ruleFor(t, "new@example.com")).toBeNull();
    expect(await ok(t, "/invitations?status=accepted")).toMatchObject({
      invitations: [{ email: "new@example.com", status: "accepted" }],
    });
  });

  it("closes sign-up again when an invitation is revoked", async () => {
    vi.stubEnv("SIGNUP_MODE", "allowlist");
    const t = deployment();
    await create(t, "new@example.com");
    const { invitations } = await ok(t, "/invitations");

    await ok(t, "/invitations/revoke", { ids: [invitations[0].id] });

    expect(await ruleFor(t, "new@example.com")).toBeNull();
    expect(await signUpStatus(t, "new@example.com", "198.51.100.3")).toBe(422);
  });

  it("skips an account, a repeat, and a blocked address whose account is gone", async () => {
    const t = deployment();
    await seed(t, PEOPLE);
    await t.run((ctx) =>
      ctx.db.insert("accessRules", { email: "gone@example.com", kind: "blocked", createdAt: 1 }),
    );
    await create(t, "twice@example.com");

    const { created, skipped } = await create(
      t,
      "ana@example.com",
      "twice@example.com",
      "gone@example.com",
      "fresh@example.com",
    );

    expect(created).toMatchObject([{ email: "fresh@example.com" }]);
    expect(skipped).toEqual(
      expect.arrayContaining([
        { email: "ana@example.com", reason: "has-account" },
        { email: "twice@example.com", reason: "pending" },
        { email: "gone@example.com", reason: "has-account" },
      ]),
    );
    expect(await ruleFor(t, "gone@example.com")).toBe("blocked");
  });

  it("forgets the address when its account is deleted", async () => {
    const t = deployment();
    await create(t, "new@example.com");
    const account = await signedIn(t, "new@example.com");
    const { createAuth } = await import("../convex/auth");
    await t.run(async (ctx) => {
      const context = await createAuth(ctx).$context;
      await context.internalAdapter.deleteUser(account.userId);
    });
    expect((await ok(t, "/invitations")).invitations).toEqual([]);
  });
});

describe("one person", () => {
  it("shows the plan changes in the activity", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-01-01T00:00:00Z") });
    const t = deployment();
    const [bea] = await seed(t, PEOPLE);
    await t.mutation(internal.subscriptions.grantPlan, {
      userId: bea!,
      months: 3,
      note: "Beta tester",
      expectedUpdatedAt: null,
    });

    const profile = await ok(t, `/profile?userId=${bea}`);

    expect(profile.user).toMatchObject({ id: bea, email: "bea@example.com" });
    expect(profile.activity.events).toMatchObject([
      { source: "Plan", event: "Pro given until 1 Apr 2026", subject: "Beta tester" },
    ]);
    vi.useRealTimers();
    expect((await request(t, "/profile?userId=not-an-id")).status).toBe(404);
  });

  it("lists live sessions by device, with no token, address or user agent", async () => {
    const t = deployment();
    const ada = await signedIn(t, "ada@example.com");
    const [session] = await sessionsOf(t, ada.userId);

    const answer = await ok(t, `/sessions?userId=${ada.userId}`);

    expect(answer.sessions).toHaveLength(1);
    expect(Object.keys(answer.sessions[0]).sort()).toEqual([
      "createdAt",
      "current",
      "device",
      "expiresAt",
      "id",
    ]);
    expect(JSON.stringify(answer)).not.toContain(session!.token);
  });

  it("ends one session of that person only, or all of them", async () => {
    const t = deployment();
    const ada = await signedIn(t, "ada@example.com");
    const grace = await signedIn(t, "grace@example.com");
    expect(await signInStatus(t, "ada@example.com")).toBe(200);
    const [first] = await sessionsOf(t, ada.userId);
    const [other] = await sessionsOf(t, grace.userId);
    const end = (sessionId: string) =>
      request(t, "/sessions/revoke", { userId: ada.userId, sessionId });

    // Another person's session, and an id that is no id, end nothing and break nothing.
    for (const sessionId of [other!._id, "not-an-id"]) {
      expect((await end(sessionId)).status, sessionId).toBeLessThan(500);
    }
    expect(await sessionsOf(t, grace.userId)).toHaveLength(1);
    expect(await sessionsOf(t, ada.userId)).toHaveLength(2);

    expect((await end(first!._id)).status).toBe(200);
    expect((await sessionsOf(t, ada.userId)).map((row) => row._id)).not.toContain(first!._id);

    await ok(t, "/sessions/revoke-all", { userId: ada.userId });
    expect(await sessionsOf(t, ada.userId)).toEqual([]);
    expect(await sessionsOf(t, grace.userId)).toHaveLength(1);
  });

  it.each([
    [
      "Mozilla/5.0 (Macintosh) AppleWebKit/537 Kaipu/1 Chrome/130 Electron/33 Safari/537",
      "Kaipu desktop · macOS",
    ],
    ["Mozilla/5.0 (Windows NT 10.0) Chrome/130 Safari/537 Edg/130", "Edge · Windows"],
    ["Mozilla/5.0 (iPhone; like Mac OS X) Version/18 Safari/604", "Safari · iOS"],
    ["Mozilla/5.0 (Linux; Android 15) Chrome/130 Safari/537", "Chrome · Android"],
    ["curl/8", null],
    [null, null],
  ])("names the device of %s", (userAgent, label) => {
    expect(deviceLabel(userAgent)).toBe(label);
  });
});

describe("tags, segments and notes", () => {
  it("filters the accounts by tag and keeps a segment of them", async () => {
    const t = deployment();
    const [bea, ana] = await seed(t, PEOPLE);
    const tag = await ok(t, "/tags/create", { name: "Beta" });

    await ok(t, "/tags/assign", { tagIds: [tag.id], userIds: [bea, ana] });
    await ok(t, "/segments/create", { name: "Testers", tagIds: [tag.id] });

    expect(emailsOf(await list(t, { tags: tag.id })).sort()).toEqual([
      "ana@example.com",
      "bea@example.com",
    ]);
    const { userIds } = await ok(t, `/segments/targets?tags=${tag.id}`);
    expect(userIds.sort()).toEqual([ana, bea].sort());
    expect((await ok(t, "/segments")).segments).toMatchObject([{ name: "Testers" }]);
  });

  it("keeps notes about one person, and refuses an edit over a newer version", async () => {
    const t = deployment();
    const [bea, ana] = await seed(t, PEOPLE);
    const note = await ok(t, "/notes/create", { userId: bea, body: "Asked for a refund" });
    const edit = { userId: bea, id: note.id, version: note.version, body: "Refunded" };

    await ok(t, "/notes/update", edit);

    expect((await request(t, "/notes/update", edit)).status).toBe(409);
    expect((await ok(t, `/notes?userId=${bea}`)).notes).toMatchObject([{ body: "Refunded" }]);
    expect((await ok(t, `/notes?userId=${ana}`)).total).toBe(0);
  });
});

describe("exporting and deleting an account", () => {
  /** Ada signed up by invitation; she and Grace have a tag and a note each. */
  async function twoPeople(t: Deployment) {
    await ok(t, "/invitations/create", { emails: ["ada@example.com"] });
    const ada = await signedIn(t, "ada@example.com");
    const grace = await signedIn(t, "grace@example.com");
    const tag = await ok(t, "/tags/create", { name: "Beta" });
    const userIds = [ada.userId, grace.userId];
    await ok(t, "/tags/assign", { tagIds: [tag.id], userIds });
    for (const userId of userIds) await ok(t, "/notes/create", { userId, body: "A private note" });
    return { ada, grace, tagId: tag.id as string };
  }

  const kitRows = (t: Deployment, model: string) =>
    t.run((ctx) =>
      ctx.runQuery(components.adminKit.store.read, { op: "findMany", model, query: {} }),
    ) as Promise<{ userId: string }[]>;

  const expectOnlyGraceLeft = async (t: Deployment, graceId: string) => {
    for (const model of ["peopleUserTag", "peopleNote"]) {
      expect(
        (await kitRows(t, model)).map((row) => row.userId),
        model,
      ).toEqual([graceId]);
    }
    expect(await kitRows(t, "peopleInvitation")).toEqual([]);
  };

  it("exports what Kaipu and the kit hold, with no note, token or password", async () => {
    const t = deployment();
    const { ada } = await twoPeople(t);
    const [session] = await sessionsOf(t, ada.userId);

    const prepared = await ok(t, "/export", { userId: ada.userId });
    const archive = await ok(t, "/export/download", { token: prepared.token });

    expect(archive.complete).toBe(true);
    const records = Object.fromEntries(
      archive.modules.map((module: { id: string; records: unknown }) => [
        module.id,
        module.records,
      ]),
    );
    expect(records.account).toMatchObject({
      email: "ada@example.com",
      host: {
        plan: null,
        storage: { usedBytes: 0 },
        signInMethods: [{ method: "credential" }],
        sessions: [{ id: session!._id }],
      },
    });
    expect(records.people).toMatchObject({
      tags: ["Beta"],
      invitations: [{ email: "ada@example.com", status: "accepted" }],
    });
    const text = JSON.stringify(archive);
    for (const secret of ["A private note", session!.token, "password"]) {
      expect(text).not.toContain(secret);
    }
  });

  it("deletes the account at once, with everything kept about it, and repeats safely", async () => {
    const t = deployment();
    const { ada, grace } = await twoPeople(t);
    const target = { userId: ada.userId, email: "ada@example.com" };

    expect(await ok(t, "/delete", target)).toMatchObject({ status: "completed", review: [] });

    expect(emailsOf(await list(t))).toEqual(["grace@example.com"]);
    await expectOnlyGraceLeft(t, grace.userId);
    expect(await sessionsOf(t, ada.userId)).toEqual([]);
    await t.run(async (ctx) => {
      expect(await ctx.db.query("cloudPurge").collect()).toMatchObject([{ userId: ada.userId }]);
      // The kit blocks first. That block must not keep the address out for good.
      expect(await ctx.db.query("accessRules").collect()).toEqual([]);
    });
    expect(await ok(t, "/delete", target)).toMatchObject({ status: "completed" });
    expect((await ok(t, "/deletions")).deletions).toEqual([]);
  });

  it("refuses a wrong email, an administrator, and any token but the ops panel's", async () => {
    const t = deployment();
    const { ada } = await twoPeople(t);
    const target = { userId: ada.userId, email: "ada@example.com" };
    const refusal = async (body: object, authorization?: string) => {
      const response = await request(t, "/delete", body, authorization);
      return [response.status, ((await response.json()) as { code: string }).code];
    };

    expect(await refusal({ ...target, email: "grace@example.com" })).toEqual([
      409,
      "EMAIL_MISMATCH",
    ]);
    const command = "command-token-command-token-command-1";
    vi.stubEnv("ADMIN_KIT_TOKEN", command);
    expect(await refusal(target, `Bearer ${command}`)).toEqual([403, "CONFIRMATION_REQUIRED"]);
    vi.stubEnv("ADMIN_USER_IDS", ada.userId);
    expect(await refusal(target)).toEqual([403, "PROTECTED_ACCOUNT"]);

    expect((await list(t)).users).toMatchObject([{ status: "active" }, { status: "active" }]);
  });

  it("forgets the tags, notes and invitation of an account deleted outside the panel", async () => {
    const t = deployment();
    const { ada, grace } = await twoPeople(t);
    const { createAuth } = await import("../convex/auth");
    await t.run(async (ctx) => {
      const context = await createAuth(ctx).$context;
      await context.internalAdapter.deleteUser(ada.userId);
    });
    await expectOnlyGraceLeft(t, grace.userId);
  });
});

it("logs no email, name, reason or secret", async () => {
  const t = deployment();
  const [, ana] = await seed(t, PEOPLE);
  await list(t, { search: "ana" });
  await block(t, ana!, "A private reason");
  await ok(t, "/invitations/create", { emails: ["ana@example.com", "new@example.com"] });
  await ok(t, `/profile?userId=${ana}`);
  await ok(t, `/sessions?userId=${ana}`);
  await ok(t, "/notes/create", { userId: ana, body: "A secret note" });
  await ok(t, "/delete", { userId: ana, email: "ana@example.com" });
  await request(t, "/list", undefined, "Bearer nope");

  const logs = network.logs.join("\n");
  for (const text of [
    SECRET,
    "ana@example.com",
    "new@example.com",
    "Ana Torres",
    "private reason",
    "secret note",
  ]) {
    expect(logs).not.toContain(text);
  }
});
