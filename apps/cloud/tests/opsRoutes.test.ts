/** `/ops/v1/*`: how the ops panel changes a plan, and who may ask. */
import { PLANS } from "@kaipu/domain/constants";
import { describe, expect, it, vi } from "vitest";

import { components } from "../convex/_generated/api";
import { deployment, network, setupTestDeployment, type Deployment } from "./helpers";

setupTestDeployment();

const SECRET = "ops-secret-ops-secret-ops-secret-01";
const ROUTES = [
  ["people.grantPlan", { id: "some-id", months: null, expectedUpdatedAt: null }],
  ["people.revokePlan", { id: "some-id", expectedUpdatedAt: 0 }],
  ["people.planHistory", { id: "some-id" }],
] as const;

interface Options {
  authorization?: string | null;
  ip?: string;
  method?: string;
  raw?: string;
}

function ops(t: Deployment, name: string, body: object, options: Options = {}) {
  const authorization =
    options.authorization === undefined ? `Bearer ${SECRET}` : options.authorization;
  const method = options.method ?? "POST";
  return t.fetch(`/ops/v1/${name}`, {
    method,
    headers: {
      "content-type": "application/json",
      "x-forwarded-for": options.ip ?? "203.0.113.20",
      ...(authorization === null ? {} : { authorization }),
    },
    ...(method === "GET" ? {} : { body: options.raw ?? JSON.stringify(body) }),
  });
}

const configure = () => vi.stubEnv("OPS_API_SECRET", SECRET);

async function seed(t: Deployment, people: [email: string, name: string][]) {
  return t.run(async (ctx) => {
    const ids: string[] = [];
    for (const [email, name] of people) {
      const user = (await ctx.runMutation(components.betterAuth.adapter.create, {
        input: {
          model: "user",
          data: {
            email,
            name,
            emailVerified: true,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          },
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

describe("who may call", () => {
  it("answers as if it did not exist when there is no secret", async () => {
    const t = deployment();
    const missing = await t.fetch("/ops/v1/nothing", { method: "POST" });
    const expected = await missing.json();

    for (const [name, body] of ROUTES) {
      for (const authorization of [null, `Bearer ${SECRET}`, "Bearer "]) {
        const response = await ops(t, name, body, { authorization });
        expect(response.status, name).toBe(404);
        expect(await response.json()).toEqual(expected);
      }
    }
  });

  it("treats a short secret as unset, and says so once", async () => {
    const t = deployment();
    const short = "x".repeat(31);
    vi.stubEnv("OPS_API_SECRET", short);

    for (const [name, body] of ROUTES) {
      const response = await ops(t, name, body, { authorization: `Bearer ${short}` });
      expect(response.status, name).toBe(404);
    }

    const complaints = network.logs.filter((line) => line.includes("OPS_API_SECRET"));
    expect(complaints).toHaveLength(1);
    expect(complaints[0]).not.toContain(short);
  });

  it("refuses a missing or wrong bearer on every route", async () => {
    const t = deployment();
    configure();

    for (const [name, body] of ROUTES) {
      for (const authorization of [
        null,
        "Bearer ",
        "Bearer wrong",
        `Bearer ${SECRET}x`,
        `Bearer ${SECRET.slice(0, -1)}`,
        `Basic ${SECRET}`,
        SECRET,
      ]) {
        const response = await ops(t, name, body, {
          authorization,
          ip: `198.51.100.${Math.floor(Math.random() * 250)}`,
        });
        // A random address can repeat often enough to be limited, which is also a refusal.
        expect([401, 429], `${name} ${authorization}`).toContain(response.status);
        expect(response.headers.get("cache-control")).toBe("no-store");
      }
    }
    const first = await ops(
      t,
      "people.planHistory",
      { id: "some-id" },
      { authorization: null, ip: "a" },
    );
    expect(first.status).toBe(401);
    expect(first.headers.get("www-authenticate")).toBe("Bearer");
  });

  it("limits failures by address, and never refuses the right secret", async () => {
    const t = deployment();
    configure();
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-19T12:00:00Z") });
    const wrong = (ip = "203.0.113.9") =>
      ops(t, "people.planHistory", { id: "some-id" }, { authorization: "Bearer no", ip });

    for (let i = 0; i < 10; i++) expect((await wrong()).status).toBe(401);
    const limited = await wrong();
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("60");
    expect((await wrong("203.0.113.8")).status).toBe(401);
    const right = await ops(t, "people.planHistory", { id: "some-id" }, { ip: "203.0.113.9" });
    expect(right.status).toBe(200);

    vi.setSystemTime(Date.now() + 60_000);
    expect((await wrong()).status).toBe(401);
  });

  it("has no other method and refuses a body it does not understand", async () => {
    const t = deployment();
    configure();

    expect((await ops(t, "people.planHistory", {}, { method: "GET" })).status).toBe(404);
    for (const [name] of ROUTES) {
      expect((await ops(t, name, {}, { raw: "not json" })).status, name).toBe(400);
      expect((await ops(t, name, { other: 1 })).status, name).toBe(400);
    }
  });

  it("logs no email, name or secret", async () => {
    const t = deployment();
    configure();
    const [, ana] = await seed(t, PEOPLE);

    await ops(t, "people.planHistory", { id: "some-id" });
    await ops(t, "people.planHistory", { id: ana! }, { authorization: "Bearer nope" });
    await ops(t, "people.grantPlan", {
      id: ana!,
      months: 3,
      note: "beta tester note",
      expectedUpdatedAt: null,
    });
    await ops(t, "people.planHistory", { id: ana! });
    const row = (await t.run((ctx) => ctx.db.query("subscriptions").collect()))[0]!;
    await ops(t, "people.revokePlan", { id: ana!, expectedUpdatedAt: row.updatedAt });

    const logs = network.logs.join("\n");
    for (const secret of [SECRET, "ana@example.com", "Ana Torres", "nope", "beta tester note"]) {
      expect(logs).not.toContain(secret);
    }
  });
});

interface ApiPerson {
  id: string;
  email: string;
  name: string;
  subscription: {
    plan: string;
    status: string;
    provider: string;
    currentPeriodEnd: number | null;
    inForce: boolean;
    updatedAt: number;
  } | null;
  storage: { usedBytes: number; capacityBytes: number | null };
}

interface ApiEvent {
  id: string;
  kind: string;
  source: string;
  plan: string;
  months: number | null;
  periodStart: number | null;
  periodEnd: number | null;
  note: string | null;
  createdAt: number;
}

async function planHistory(
  t: Deployment,
  id: string,
): Promise<{ person: ApiPerson | null; events: ApiEvent[] }> {
  const response = await ops(t, "people.planHistory", { id });
  expect(response.status).toBe(200);
  return (await response.json()) as { person: ApiPerson | null; events: ApiEvent[] };
}

describe("plans through the API", () => {
  it("grants, renews and revokes a plan, checking the row, person and events", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-01-01T00:00:00Z") });
    const t = deployment();
    configure();
    vi.stubEnv("PLANS_ENFORCED", "true");
    vi.stubEnv("STORAGE_QUOTA_ENFORCED", "true");
    const [, ana] = await seed(t, PEOPLE);
    const near = (actual: number | null | undefined, expected: number) => {
      expect(actual, "timestamp").toEqual(expect.any(Number));
      expect(Math.abs((actual as number) - expected)).toBeLessThan(1000);
    };

    const granted = await ops(t, "people.grantPlan", {
      id: ana!,
      months: 3,
      note: "  beta tester  ",
      expectedUpdatedAt: null,
    });
    expect(granted.status).toBe(200);
    expect(await granted.json()).toEqual({ result: "granted" });
    const row1 = await t.run((ctx) => ctx.db.query("subscriptions").collect());
    const firstRow = row1[0]!;
    expect(firstRow).toMatchObject({
      userId: ana,
      plan: "pro",
      status: "active",
      provider: "manual",
    });
    expect(firstRow.providerRef).toBeUndefined();
    near(firstRow.updatedAt, Date.UTC(2026, 0, 1));
    near(firstRow.currentPeriodEnd, Date.UTC(2026, 3, 1));

    const afterGrant = await planHistory(t, ana!);
    expect(afterGrant.person?.subscription).toEqual({
      plan: "pro",
      status: "active",
      provider: "manual",
      currentPeriodEnd: firstRow.currentPeriodEnd,
      inForce: true,
      updatedAt: firstRow.updatedAt,
    });
    expect(afterGrant.person?.storage).toEqual({
      usedBytes: 0,
      capacityBytes: PLANS.pro.cloudStorageBytes,
    });
    expect(afterGrant.events).toHaveLength(1);
    expect(afterGrant.events[0]).toMatchObject({
      id: expect.any(String),
      kind: "granted",
      source: "ops",
      plan: "pro",
      months: 3,
      note: "beta tester",
    });
    expect(afterGrant.events[0]?.periodStart).toBe(firstRow.updatedAt);
    expect(afterGrant.events[0]?.createdAt).toBe(firstRow.updatedAt);
    expect(afterGrant.events[0]?.periodEnd).toBe(firstRow.currentPeriodEnd);

    vi.setSystemTime(new Date("2026-03-20T12:00:00Z"));
    const renewed = await ops(t, "people.grantPlan", {
      id: ana!,
      months: 6,
      expectedUpdatedAt: firstRow.updatedAt,
    });
    expect(await renewed.json()).toEqual({ result: "renewed" });
    const secondRow = (await t.run((ctx) => ctx.db.query("subscriptions").collect()))[0]!;
    near(secondRow.updatedAt, Date.UTC(2026, 2, 20, 12));
    near(secondRow.currentPeriodEnd, Date.UTC(2026, 9, 1));
    const afterRenew = await planHistory(t, ana!);
    expect(afterRenew.events).toHaveLength(2);
    expect(afterRenew.events[0]).toMatchObject({
      id: expect.any(String),
      kind: "renewed",
      source: "ops",
      plan: "pro",
      months: 6,
      note: null,
    });
    expect(afterRenew.events[0]?.periodStart).toBe(firstRow.currentPeriodEnd);
    expect(afterRenew.events[0]?.periodEnd).toBe(secondRow.currentPeriodEnd);
    expect(afterRenew.events[0]?.createdAt).toBe(secondRow.updatedAt);

    const revoked = await ops(t, "people.revokePlan", {
      id: ana!,
      expectedUpdatedAt: secondRow.updatedAt,
    });
    expect(await revoked.json()).toEqual({ result: "revoked" });
    expect(await t.run((ctx) => ctx.db.query("subscriptions").collect())).toEqual([]);
    const afterRevoke = await planHistory(t, ana!);
    expect(afterRevoke.person?.subscription).toBeNull();
    expect(afterRevoke.person?.storage).toEqual({
      usedBytes: 0,
      capacityBytes: PLANS.free.cloudStorageBytes,
    });
    expect(afterRevoke.events).toHaveLength(3);
    expect(afterRevoke.events[0]).toMatchObject({
      id: expect.any(String),
      kind: "revoked",
      source: "ops",
      plan: "pro",
      months: null,
      periodStart: null,
      note: null,
    });
    expect(afterRevoke.events[0]?.periodEnd).toBe(afterRevoke.events[0]?.createdAt);
    near(afterRevoke.events[0]?.periodEnd, Date.UTC(2026, 2, 20, 12));
    expect(afterRevoke.events.map((event) => event.kind)).toEqual([
      "revoked",
      "renewed",
      "granted",
    ]);
  });

  it("adds the months once when the same expectedUpdatedAt is sent twice", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-01-01T00:00:00Z") });
    const t = deployment();
    configure();
    const [, ana] = await seed(t, PEOPLE);
    const near = (actual: number | undefined, expected: number) => {
      expect(actual, "timestamp").toEqual(expect.any(Number));
      expect(Math.abs((actual as number) - expected)).toBeLessThan(1000);
    };

    await ops(t, "people.grantPlan", {
      id: ana!,
      months: 1,
      expectedUpdatedAt: null,
    });
    const [row1] = await t.run((ctx) => ctx.db.query("subscriptions").collect());
    near(row1!.currentPeriodEnd, Date.UTC(2026, 1, 1));

    const retryBody = {
      id: ana!,
      months: 2,
      expectedUpdatedAt: row1!.updatedAt,
    };
    const first = await ops(t, "people.grantPlan", retryBody);
    expect(await first.json()).toEqual({ result: "renewed" });
    const second = await ops(t, "people.grantPlan", retryBody);
    expect(await second.json()).toEqual({ result: "changed" });

    const rows = await t.run((ctx) => ctx.db.query("subscriptions").collect());
    near(rows[0]!.currentPeriodEnd, Date.UTC(2026, 3, 1));
    expect(rows[0]!.updatedAt).toBeGreaterThan(row1!.updatedAt);
    const events = await t.run((ctx) => ctx.db.query("subscriptionEvents").collect());
    expect(events.map((event) => event.kind).sort()).toEqual(["granted", "renewed"]);
    expect(await planHistory(t, ana!)).toMatchObject({
      events: [
        { kind: "renewed", months: 2 },
        { kind: "granted", months: 1 },
      ],
    });
  });

  it("answers changed when a row appeared or went away", async () => {
    const t = deployment();
    configure();
    const [bea, ana] = await seed(t, [
      ["bea@example.com", "Bea"],
      ["ana@example.com", "Ana"],
    ]);

    for (const body of [
      { id: ana!, months: 1, expectedUpdatedAt: 5 },
      { id: ana!, months: null, expectedUpdatedAt: 5 },
    ]) {
      expect(await (await ops(t, "people.grantPlan", body)).json()).toEqual({
        result: "changed",
      });
    }
    expect(
      await (await ops(t, "people.revokePlan", { id: ana!, expectedUpdatedAt: 5 })).json(),
    ).toEqual({ result: "changed" });
    expect(await t.run((ctx) => ctx.db.query("subscriptions").collect())).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("subscriptionEvents").collect())).toEqual([]);

    await t.run((ctx) =>
      ctx.db.insert("subscriptions", {
        userId: bea!,
        plan: "pro",
        status: "active",
        provider: "manual",
        createdAt: 10,
        updatedAt: 100,
      }),
    );
    expect(
      await (
        await ops(t, "people.grantPlan", {
          id: bea!,
          months: 1,
          expectedUpdatedAt: null,
        })
      ).json(),
    ).toEqual({ result: "changed" });
    expect(
      await (
        await ops(t, "people.revokePlan", {
          id: bea!,
          expectedUpdatedAt: 99,
        })
      ).json(),
    ).toEqual({ result: "changed" });
    expect(await t.run((ctx) => ctx.db.query("subscriptions").collect())).toMatchObject([
      { userId: bea, updatedAt: 100 },
    ]);
    expect(await t.run((ctx) => ctx.db.query("subscriptionEvents").collect())).toEqual([]);
  });

  it("answers open_ended without changing the row or adding an event", async () => {
    const t = deployment();
    configure();
    const [, ana] = await seed(t, PEOPLE);

    const first = await ops(t, "people.grantPlan", {
      id: ana!,
      months: null,
      expectedUpdatedAt: null,
    });
    expect(await first.json()).toEqual({ result: "granted" });
    const [row] = await t.run((ctx) => ctx.db.query("subscriptions").collect());
    expect(row).toMatchObject({ plan: "pro", status: "active", provider: "manual" });
    expect(row!.currentPeriodEnd).toBeUndefined();

    const second = await ops(t, "people.grantPlan", {
      id: ana!,
      months: 3,
      expectedUpdatedAt: row!.updatedAt,
    });
    expect(await second.json()).toEqual({ result: "open_ended" });
    const rows = await t.run((ctx) => ctx.db.query("subscriptions").collect());
    expect(rows).toMatchObject([{ plan: "pro", updatedAt: row!.updatedAt }]);
    expect(rows[0]!.currentPeriodEnd).toBeUndefined();
    const events = await t.run((ctx) => ctx.db.query("subscriptionEvents").collect());
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: "granted" });
    expect(events[0]?.months).toBeUndefined();
    expect(events[0]?.periodEnd).toBeUndefined();
  });

  it("answers provider_owned with 200 for a stripe row and leaves it untouched", async () => {
    const t = deployment();
    configure();
    const [, ana] = await seed(t, PEOPLE);
    await t.run((ctx) =>
      ctx.db.insert("subscriptions", {
        userId: ana!,
        plan: "pro",
        status: "active",
        provider: "stripe",
        providerRef: "sub_1",
        createdAt: 1,
        updatedAt: 2,
      }),
    );

    const grant = await ops(t, "people.grantPlan", {
      id: ana!,
      months: 3,
      expectedUpdatedAt: null,
    });
    expect(grant.status).toBe(200);
    expect(await grant.json()).toEqual({ result: "provider_owned" });
    const revoke = await ops(t, "people.revokePlan", {
      id: ana!,
      expectedUpdatedAt: 2,
    });
    expect(revoke.status).toBe(200);
    expect(await revoke.json()).toEqual({ result: "provider_owned" });

    expect(await t.run((ctx) => ctx.db.query("subscriptions").collect())).toMatchObject([
      { provider: "stripe", providerRef: "sub_1", updatedAt: 2 },
    ]);
    expect(await t.run((ctx) => ctx.db.query("subscriptionEvents").collect())).toEqual([]);
    expect(await planHistory(t, ana!)).toEqual({
      person: expect.objectContaining({
        subscription: {
          plan: "pro",
          status: "active",
          provider: "stripe",
          currentPeriodEnd: null,
          inForce: true,
          updatedAt: 2,
        },
      }),
      events: [],
    });
  });

  it("answers not_found for unknown or malformed ids and rejects invalid ids", async () => {
    const t = deployment();
    configure();

    for (const id of ["not-an-id", "missing-id"]) {
      expect(
        await (await ops(t, "people.grantPlan", { id, months: 1, expectedUpdatedAt: null })).json(),
      ).toEqual({ result: "not_found" });
      expect(
        await (await ops(t, "people.revokePlan", { id, expectedUpdatedAt: 0 })).json(),
      ).toEqual({ result: "not_found" });
      expect(await planHistory(t, id)).toEqual({ person: null, events: [] });
    }
    for (const id of ["", "x".repeat(129)]) {
      expect(
        (
          await ops(t, "people.grantPlan", {
            id,
            months: 1,
            expectedUpdatedAt: null,
          })
        ).status,
      ).toBe(400);
      expect((await ops(t, "people.revokePlan", { id, expectedUpdatedAt: 0 })).status).toBe(400);
      expect((await ops(t, "people.planHistory", { id })).status).toBe(400);
    }
  });

  it("rejects out-of-range months, notes and expected versions", async () => {
    const t = deployment();
    configure();
    const [, ana] = await seed(t, PEOPLE);

    for (const months of [0, 37, 1.5]) {
      expect(
        (
          await ops(t, "people.grantPlan", {
            id: ana!,
            months,
            expectedUpdatedAt: null,
          })
        ).status,
        `months ${months}`,
      ).toBe(400);
    }
    expect(
      (
        await ops(t, "people.grantPlan", {
          id: ana!,
          months: 1,
          note: "x".repeat(201),
          expectedUpdatedAt: null,
        })
      ).status,
    ).toBe(400);
    expect((await ops(t, "people.grantPlan", { id: ana!, months: 1 })).status).toBe(400);
    expect((await ops(t, "people.revokePlan", { id: ana!, expectedUpdatedAt: null })).status).toBe(
      400,
    );
    expect(await t.run((ctx) => ctx.db.query("subscriptions").collect())).toEqual([]);
  });

  it("answers subscription and storage for every row state, with null capacity when quota is off", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-01-15T00:00:00Z") });
    const t = deployment();
    configure();
    const accounts: [string, string][] = [
      ["a@example.com", "A"],
      ["b@example.com", "B"],
      ["c@example.com", "C"],
      ["d@example.com", "D"],
      ["e@example.com", "E"],
    ];
    const ids = await seed(t, accounts);
    vi.stubEnv("PLANS_ENFORCED", "true");
    vi.stubEnv("STORAGE_QUOTA_ENFORCED", "true");
    const future = Date.UTC(2026, 1, 1);
    const past = Date.UTC(2026, 0, 1);
    await t.run(async (ctx) => {
      await ctx.db.insert("cloudStorageAccounts", {
        userId: ids[0]!,
        usedBytes: 400,
        reservedBytes: 50,
        pendingUploads: 1,
        updatedAt: 1,
      });
      await ctx.db.insert("cloudStorageAccounts", {
        userId: ids[1]!,
        usedBytes: 1000,
        reservedBytes: 0,
        pendingUploads: 0,
        updatedAt: 2,
      });
      await ctx.db.insert("subscriptions", {
        userId: ids[1]!,
        plan: "pro",
        status: "active",
        provider: "manual",
        currentPeriodEnd: future,
        createdAt: 10,
        updatedAt: 10,
      });
      await ctx.db.insert("subscriptions", {
        userId: ids[2]!,
        plan: "pro",
        status: "active",
        provider: "manual",
        currentPeriodEnd: past,
        createdAt: 11,
        updatedAt: 11,
      });
      await ctx.db.insert("subscriptions", {
        userId: ids[3]!,
        plan: "free",
        status: "active",
        provider: "manual",
        createdAt: 12,
        updatedAt: 12,
      });
      await ctx.db.insert("subscriptions", {
        userId: ids[4]!,
        plan: "pro",
        status: "canceled",
        provider: "stripe",
        providerRef: "sub_5",
        currentPeriodEnd: future,
        createdAt: 13,
        updatedAt: 13,
      });
    });

    const people = async () =>
      Promise.all(ids.map(async (id) => (await planHistory(t, id)).person));
    const free = PLANS.free.cloudStorageBytes;
    const pro = PLANS.pro.cloudStorageBytes;
    expect(await people()).toEqual([
      {
        id: ids[0],
        email: "a@example.com",
        name: "A",
        subscription: null,
        storage: { usedBytes: 400, capacityBytes: free },
      },
      {
        id: ids[1],
        email: "b@example.com",
        name: "B",
        subscription: {
          plan: "pro",
          status: "active",
          provider: "manual",
          currentPeriodEnd: future,
          inForce: true,
          updatedAt: 10,
        },
        storage: { usedBytes: 1000, capacityBytes: pro },
      },
      {
        id: ids[2],
        email: "c@example.com",
        name: "C",
        subscription: {
          plan: "pro",
          status: "active",
          provider: "manual",
          currentPeriodEnd: past,
          inForce: false,
          updatedAt: 11,
        },
        storage: { usedBytes: 0, capacityBytes: free },
      },
      {
        id: ids[3],
        email: "d@example.com",
        name: "D",
        subscription: {
          plan: "free",
          status: "active",
          provider: "manual",
          currentPeriodEnd: null,
          inForce: true,
          updatedAt: 12,
        },
        storage: { usedBytes: 0, capacityBytes: free },
      },
      {
        id: ids[4],
        email: "e@example.com",
        name: "E",
        subscription: {
          plan: "pro",
          status: "canceled",
          provider: "stripe",
          currentPeriodEnd: future,
          inForce: false,
          updatedAt: 13,
        },
        storage: { usedBytes: 0, capacityBytes: free },
      },
    ]);

    vi.stubEnv("STORAGE_QUOTA_ENFORCED", "false");
    const uncapped = await people();
    for (const person of uncapped) {
      expect(person?.storage.capacityBytes).toBeNull();
    }
    expect(uncapped.map((person) => person?.storage.usedBytes)).toEqual([400, 1000, 0, 0, 0]);
    expect(uncapped[1]?.subscription?.inForce).toBe(true);
  });
});
