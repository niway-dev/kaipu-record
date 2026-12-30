/** `/ops/v1/*`: how the ops panel looks people up, and who may ask. */
import { describe, expect, it, vi } from "vitest";

import { components } from "../convex/_generated/api";
import { SEARCH_DEADLINE_MS, SEARCH_PAGE_SIZE } from "../convex/lib/opsRoutes";
import { deployment, network, setupTestDeployment, type Deployment } from "./helpers";

setupTestDeployment();

const SECRET = "ops-secret-ops-secret-ops-secret-01";
const ROUTES = [
  ["users.findByEmail", { email: "ana@example.com" }],
  ["users.findByIds", { ids: [] }],
  ["users.search", { query: "ana" }],
  ["invites.list", {}],
  ["invites.add", { emails: ["new@example.com"] }],
  ["invites.cancel", { email: "new@example.com" }],
  ["people.list", {}],
  ["people.block", { id: "some-id" }],
  ["people.unblock", { id: "some-id" }],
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

async function searched(t: Deployment, query: string) {
  const response = await ops(t, "users.search", { query });
  expect(response.status).toBe(200);
  const { users } = (await response.json()) as { users: { email: string }[] };
  return users.map((user) => user.email);
}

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
    const first = await ops(t, "users.search", { query: "ana" }, { authorization: null, ip: "a" });
    expect(first.status).toBe(401);
    expect(first.headers.get("www-authenticate")).toBe("Bearer");
  });

  it("limits failures by address, and never refuses the right secret", async () => {
    const t = deployment();
    configure();
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-19T12:00:00Z") });
    const wrong = (ip = "203.0.113.9") =>
      ops(t, "users.search", { query: "ana" }, { authorization: "Bearer no", ip });

    for (let i = 0; i < 10; i++) expect((await wrong()).status).toBe(401);
    const limited = await wrong();
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("60");
    expect((await wrong("203.0.113.8")).status).toBe(401);
    const right = await ops(t, "users.search", { query: "ana" }, { ip: "203.0.113.9" });
    expect(right.status).toBe(200);

    vi.setSystemTime(Date.now() + 60_000);
    expect((await wrong()).status).toBe(401);
  });

  it("has no other method and refuses a body it does not understand", async () => {
    const t = deployment();
    configure();

    expect((await ops(t, "users.search", {}, { method: "GET" })).status).toBe(404);
    for (const [name] of ROUTES) {
      expect((await ops(t, name, {}, { raw: "not json" })).status, name).toBe(400);
      expect((await ops(t, name, { other: 1 })).status, name).toBe(400);
    }
  });
});

describe("looking people up", () => {
  it("finds one by email, however it was typed, with id, email and name only", async () => {
    const t = deployment();
    configure();
    const [, ana] = await seed(t, PEOPLE);

    const found = await ops(t, "users.findByEmail", { email: "  ANA@Example.com " });
    const nobody = await ops(t, "users.findByEmail", { email: "nobody@example.com" });

    expect(found.headers.get("cache-control")).toBe("no-store");
    expect(await found.json()).toEqual({
      user: { id: ana, email: "ana@example.com", name: "Ana Torres" },
    });
    expect(await nobody.json()).toEqual({ user: null });
  });

  it("finds by id, skipping unknown ones, and takes 100 at most", async () => {
    const t = deployment();
    configure();
    const [bea, ana] = await seed(t, PEOPLE);
    const byIds = (ids: string[]) => ops(t, "users.findByIds", { ids });

    const response = await byIds([ana!, "not-an-id", bea!, ana!]);
    const { users } = (await response.json()) as { users: { id: string }[] };

    expect(users.map((user) => user.id).sort()).toEqual([ana, bea].sort());
    expect(Object.keys(users[0]!).sort()).toEqual(["email", "id", "name"]);
    expect(await (await byIds([])).json()).toEqual({ users: [] });
    expect((await byIds(Array.from({ length: 100 }, () => ana!))).status).toBe(200);
    expect((await byIds(Array.from({ length: 101 }, () => ana!))).status).toBe(400);
  });

  it("searches the middle of an email or a name, ignoring case", async () => {
    const t = deployment();
    configure();
    await seed(t, PEOPLE);

    expect(await searched(t, "XAMPLE.co")).toEqual(["ana@example.com", "bea@example.com"]);
    expect(await searched(t, "  torr ")).toEqual(["ana@example.com"]);
    expect(await searched(t, "RÍOS")).toEqual(["bea@example.com"]);
    expect(await searched(t, "nobody")).toEqual([]);
    // `%` and `_` are only characters.
    expect(await searched(t, "0%")).toEqual(["carl@other.test"]);
    expect(await searched(t, "e_d")).toEqual(["dee_dee@other.test"]);
    expect(await searched(t, "%%")).toEqual([]);
  });

  it("returns nothing for under two characters", async () => {
    const t = deployment();
    configure();
    await seed(t, PEOPLE);

    for (const query of ["", "a", "  a  "]) expect(await searched(t, query), query).toEqual([]);
  });

  it("reads past one page and returns the first ten by email", async () => {
    const t = deployment();
    configure();
    const filler = Array.from({ length: SEARCH_PAGE_SIZE }, (_, i): [string, string] => [
      `a${String(i).padStart(4, "0")}@fill.test`,
      "Filler",
    ]);
    const late = Array.from({ length: 12 }, (_, i): [string, string] => [
      `z${String(i).padStart(2, "0")}@late.test`,
      "Late",
    ]);
    await seed(t, [...[...late].reverse(), ...filler]);

    expect(await searched(t, "late")).toEqual(late.slice(0, 10).map(([email]) => email));
  });

  it("stops reading once the caller has stopped waiting, and answers no partial list", async () => {
    const t = deployment();
    configure();
    const filler = Array.from({ length: SEARCH_PAGE_SIZE }, (_, i): [string, string] => [
      `a${String(i).padStart(4, "0")}@fill.test`,
      "Filler",
    ]);
    await seed(t, [["z@late.test", "Late"], ...filler]);
    // Every look at the clock finds another deadline gone by.
    let now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => (now += SEARCH_DEADLINE_MS));

    const response = await ops(t, "users.search", { query: "late" });

    expect(SEARCH_DEADLINE_MS).toBe(5_000);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: { message: "Search timed out" } });
    // Ten matches on the first page are a whole answer, however late.
    expect(await searched(t, "fill")).toHaveLength(10);
  });

  it("logs no email, name or secret", async () => {
    const t = deployment();
    configure();
    const [, ana] = await seed(t, PEOPLE);

    await ops(t, "users.search", { query: "ana" });
    await ops(t, "users.findByEmail", { email: "ana@example.com" });
    await ops(t, "users.findByIds", { ids: [ana!] });
    await ops(t, "users.search", { query: "ana" }, { authorization: "Bearer nope" });
    await ops(t, "invites.list", {});
    await ops(t, "invites.add", { emails: ["ana@example.com", "new@example.com"] });
    await ops(t, "invites.cancel", { email: "new@example.com" });
    await ops(t, "people.list", { query: "ana" });
    await ops(t, "people.block", { id: ana! });
    await ops(t, "people.unblock", { id: ana! });

    const logs = network.logs.join("\n");
    for (const secret of [SECRET, "ana@example.com", "Ana Torres", "nope"]) {
      expect(logs).not.toContain(secret);
    }
  });
});

describe("invitations through the API", () => {
  it("lists the mode, sign-up link and pending invitations newest first", async () => {
    const t = deployment();
    configure();
    vi.stubEnv("SIGNUP_MODE", "allowlist");
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-10-19T12:00:00Z") });

    const empty = await ops(t, "invites.list", {});
    expect(empty.status).toBe(200);
    expect(empty.headers.get("cache-control")).toBe("no-store");
    expect(await empty.json()).toEqual({
      mode: "allowlist",
      signUpUrl: "https://kaipu.test/auth/signup",
      invites: [],
    });

    await ops(t, "invites.add", { emails: ["first@example.com"] });
    vi.setSystemTime(Date.now() + 1000);
    await ops(t, "invites.add", { emails: ["second@example.com"] });

    const listed = (await (await ops(t, "invites.list", {})).json()) as {
      invites: Array<{ email: string; invitedAt: number }>;
    };
    expect(listed.invites).toEqual([
      { email: "second@example.com", invitedAt: Date.now() },
      { email: "first@example.com", invitedAt: Date.now() - 1000 },
    ]);
  });

  it("adds normalized addresses with one result each and refuses a bad batch", async () => {
    const t = deployment();
    configure();
    const [, ana] = await seed(t, PEOPLE);

    const added = await ops(t, "invites.add", {
      emails: [" New@Example.com ", "new@example.com", "ana@example.com"],
    });
    expect(added.status).toBe(200);
    expect(await added.json()).toEqual({
      results: [
        { email: "new@example.com", result: "invited" },
        { email: "ana@example.com", result: "has_account" },
      ],
    });
    expect(await (await ops(t, "invites.add", { emails: ["new@example.com"] })).json()).toEqual({
      results: [{ email: "new@example.com", result: "already_invited" }],
    });

    await ops(t, "people.block", { id: ana! });
    expect(await (await ops(t, "invites.add", { emails: ["ana@example.com"] })).json()).toEqual({
      results: [{ email: "ana@example.com", result: "blocked" }],
    });

    for (const body of [
      { emails: [] },
      { emails: ["not-an-email"] },
      { emails: Array.from({ length: 51 }, (_, i) => `person-${i}@example.com`) },
    ]) {
      expect((await ops(t, "invites.add", body)).status).toBe(400);
    }
  });

  it("cancels only a pending invitation, never a block", async () => {
    const t = deployment();
    configure();
    const [, ana] = await seed(t, PEOPLE);
    await ops(t, "invites.add", { emails: ["new@example.com"] });

    const cancelled = await ops(t, "invites.cancel", { email: " NEW@example.com " });
    expect(cancelled.status).toBe(200);
    expect(await cancelled.json()).toEqual({ cancelled: true });
    expect(await (await ops(t, "invites.cancel", { email: "new@example.com" })).json()).toEqual({
      cancelled: false,
    });

    await ops(t, "people.block", { id: ana! });
    expect(await (await ops(t, "invites.cancel", { email: "ana@example.com" })).json()).toEqual({
      cancelled: false,
    });
    const listed = (await (await ops(t, "people.list", {})).json()) as {
      people: Array<{ id: string; blocked: boolean }>;
    };
    expect(listed.people.find((person) => person.id === ana)?.blocked).toBe(true);
  });
});

describe("people through the API", () => {
  it("pages fifty by email with createdAt and blocked, and block/unblock toggle it", async () => {
    const t = deployment();
    configure();
    const people: [string, string][] = Array.from({ length: 55 }, (_, i) => [
      `user${String(i).padStart(2, "0")}@example.com`,
      `User ${i}`,
    ]);
    const ids = await seed(t, people);

    const first = await ops(t, "people.list", {});
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("no-store");
    const page1 = (await first.json()) as {
      people: Array<Record<string, unknown>>;
      nextCursor: string | null;
    };
    expect(page1.people).toHaveLength(50);
    expect(page1.people.map((person) => person.email)).toEqual(
      people.slice(0, 50).map(([email]) => email),
    );
    expect(page1.nextCursor).toBeTruthy();
    expect(Object.keys(page1.people[0]!).sort()).toEqual([
      "blocked",
      "createdAt",
      "email",
      "id",
      "name",
    ]);
    expect(page1.people[0]).toMatchObject({
      id: ids[0],
      email: people[0]![0],
      name: people[0]![1],
      blocked: false,
      createdAt: expect.any(Number),
    });

    expect(await (await ops(t, "people.block", { id: ids[0]! })).json()).toEqual({ found: true });
    const second = await ops(t, "people.list", { cursor: page1.nextCursor! });
    const page2 = (await second.json()) as {
      people: Array<{ email: string }>;
      nextCursor: string | null;
    };
    expect(page2.people.map((person) => person.email)).toEqual(
      people.slice(50).map(([email]) => email),
    );
    expect(page2.nextCursor).toBeNull();

    const afterBlock = (await (await ops(t, "people.list", {})).json()) as {
      people: Array<{ id: string; blocked: boolean }>;
    };
    expect(afterBlock.people[0]?.blocked).toBe(true);

    expect(await (await ops(t, "people.unblock", { id: ids[0]! })).json()).toEqual({
      found: true,
    });
    expect(await (await ops(t, "people.block", { id: "missing-id" })).json()).toEqual({
      found: false,
    });
    expect(await (await ops(t, "people.unblock", { id: "missing-id" })).json()).toEqual({
      found: false,
    });
  });

  it("reuses the bounded search for query, with nextCursor null and blocked flags", async () => {
    const t = deployment();
    configure();
    const [, ana] = await seed(t, PEOPLE);

    const found = await ops(t, "people.list", { query: "ana" });
    expect(found.status).toBe(200);
    expect(await found.json()).toEqual({
      people: [
        {
          id: ana,
          email: "ana@example.com",
          name: "Ana Torres",
          createdAt: expect.any(Number),
          blocked: false,
        },
      ],
      nextCursor: null,
    });

    await ops(t, "people.block", { id: ana! });
    const blocked = (await (await ops(t, "people.list", { query: "  ANA  " })).json()) as {
      people: Array<{ email: string; blocked: boolean }>;
      nextCursor: string | null;
    };
    expect(blocked).toMatchObject({
      people: [{ email: "ana@example.com", blocked: true }],
      nextCursor: null,
    });
  });
});
