/** `/api/admin-kit/*`: Admin Kit features mounted in apps/cloud, who may call them, and its lookups. */
import { describe, expect, it, vi } from "vitest";

import { components } from "../convex/_generated/api";
import { SEARCH_DEADLINE_MS, SEARCH_PAGE_SIZE } from "../convex/lib/userDirectory";
import { api, data, signedIn } from "./apiClient";
import { deployment, network, setupTestDeployment, type Deployment } from "./helpers";

setupTestDeployment();

const OPS_SECRET = "ops-secret-ops-secret-ops-secret-01";
const OPERATOR_TOKEN = "operator-token-operator-token-012345";
const SHORT_SECRET = "x".repeat(31);

interface RequestOptions {
  method?: string;
  authorization?: string;
  body?: unknown;
  headers?: Record<string, string>;
}

function kit(t: Deployment, path: string, options: RequestOptions = {}) {
  const method = options.method ?? (options.body === undefined ? "GET" : "POST");
  return t.fetch(`/api/admin-kit${path}`, {
    method,
    headers: {
      ...(options.body === undefined ? {} : { "content-type": "application/json" }),
      ...(options.authorization === undefined ? {} : { authorization: options.authorization }),
      ...options.headers,
    },
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
}

const asOps = (t: Deployment, path: string, options: RequestOptions = {}) =>
  kit(t, path, { ...options, authorization: `Bearer ${OPS_SECRET}` });

async function seedUsers(t: Deployment, people: [email: string, name: string][]) {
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

describe("the routes answer no one without a valid operator token", () => {
  it.each([
    ["missing tokens", {}, OPS_SECRET],
    [
      "short tokens",
      { OPS_API_SECRET: SHORT_SECRET, ADMIN_KIT_TOKEN: "y".repeat(31) },
      SHORT_SECRET,
    ],
    ["whitespace-only tokens", { OPS_API_SECRET: "   ", ADMIN_KIT_TOKEN: "  \t " }, "   "],
  ])("loads http.ts and refuses callers with %s", async (_name, env, presented) => {
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    const t = deployment();

    for (const path of ["/features/stats", "/features/config", "/features/list"]) {
      const response = await kit(t, path, { authorization: `Bearer ${presented}` });
      expect(response.status, path).toBe(401);
      expect(await response.json()).toMatchObject({ code: "UNAUTHORIZED" });
    }
  });

  it("trims a padded ADMIN_KIT_TOKEN and accepts it as the operator token", async () => {
    vi.stubEnv("ADMIN_KIT_TOKEN", `  ${OPERATOR_TOKEN}  `);
    const t = deployment();

    const response = await kit(t, "/features/stats", {
      authorization: `Bearer ${OPERATOR_TOKEN}`,
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      total: 4,
      on: 0,
      off: 0,
      targeted: 4,
      grants: 0,
      optIns: 0,
    });
  });

  it("refuses a wrong bearer, a regular Kaipu user, and ADMIN_USER_IDS", async () => {
    vi.stubEnv("OPS_API_SECRET", OPS_SECRET);
    const t = deployment();
    const ada = await signedIn(t, "ada@example.com");
    vi.stubEnv("ADMIN_USER_IDS", ada.userId);

    const wrong = await kit(t, "/features/stats", { authorization: "Bearer wrong" });
    expect(wrong.status).toBe(401);
    expect(await wrong.json()).toMatchObject({ code: "UNAUTHORIZED" });

    const bearer = await kit(t, "/features/stats", {
      authorization: `Bearer ${ada.token}`,
    });
    expect(bearer.status).toBe(401);

    const cookie = await kit(t, "/features/stats", {
      headers: { cookie: ada.client.cookie(), origin: "https://kaipu.test" },
    });
    expect(cookie.status).toBe(401);

    const profile = await kit(t, "/features/config", {
      authorization: `Bearer ${ada.token}`,
    });
    expect(profile.status).toBe(401);
  });

  it("mounts only the admin routes, not the person routes", async () => {
    vi.stubEnv("OPS_API_SECRET", OPS_SECRET);
    const t = deployment();

    expect((await kit(t, "/features/me")).status).toBe(404);
    expect((await asOps(t, "/features/me")).status).toBe(404);
    expect((await asOps(t, "/features/labs")).status).toBe(404);
    const optIn = await asOps(t, "/features/opt-in", {
      body: { key: "synced-workspaces", enabled: true },
    });
    expect(optIn.status).toBe(404);
  });

  it("answers 404 for an unknown route under the prefix", async () => {
    vi.stubEnv("OPS_API_SECRET", OPS_SECRET);
    const t = deployment();

    expect((await asOps(t, "/not-a-route")).status).toBe(404);
  });
});

describe("an operator token reads and writes features", () => {
  it("reads config and list, writes set-state, and GET /api/v1/flags reflects it", async () => {
    vi.stubEnv("OPS_API_SECRET", OPS_SECRET);
    vi.stubEnv("ADMIN_KIT_TOKEN", OPERATOR_TOKEN);
    const t = deployment();

    const config = await asOps(t, "/features/config");
    expect(config.status).toBe(200);
    expect(await config.json()).toMatchObject({
      features: [
        { key: "synced-workspaces", default: false, labs: false },
        { key: "workspace-directory", default: false, labs: false },
        { key: "cloud-uploads", default: false, labs: false },
        { key: "library-sweep", default: false, labs: false },
      ],
      modes: ["on", "off", "targeted"],
      peopleSearch: true,
    });

    const initial = await asOps(t, "/features/list");
    expect(initial.status).toBe(200);
    expect(await initial.json()).toMatchObject({
      features: [
        { key: "synced-workspaces", mode: "targeted", grants: 0, updatedBy: null },
        { key: "workspace-directory", mode: "targeted", grants: 0, updatedBy: null },
        { key: "cloud-uploads", mode: "targeted", grants: 0, updatedBy: null },
        { key: "library-sweep", mode: "targeted", grants: 0, updatedBy: null },
      ],
    });

    const written = await kit(t, "/features/set-state", {
      method: "POST",
      authorization: `Bearer ${OPERATOR_TOKEN}`,
      body: { key: "synced-workspaces", mode: "on", optInAllowed: false },
    });
    expect(written.status).toBe(200);
    expect(await written.json()).toMatchObject({
      state: {
        key: "synced-workspaces",
        mode: "on",
        updatedBy: "token:operator",
      },
    });

    expect(await data(await api(t, "/flags"))).toEqual({
      available: true,
      flags: { "synced-workspaces": "on" },
    });

    const listed = (await (await asOps(t, "/features/list")).json()) as {
      features: Array<{ key: string; mode: string; updatedBy: string | null }>;
    };
    expect(listed.features.find((feature) => feature.key === "synced-workspaces")).toMatchObject({
      mode: "on",
      updatedBy: "token:operator",
    });
  });

  it("records OPS_API_SECRET as token:ops", async () => {
    vi.stubEnv("OPS_API_SECRET", OPS_SECRET);
    const t = deployment();

    const written = await asOps(t, "/features/set-state", {
      body: { key: "cloud-uploads", mode: "off", optInAllowed: false },
    });

    expect(written.status).toBe(200);
    expect(await written.json()).toMatchObject({
      state: { key: "cloud-uploads", mode: "off", updatedBy: "token:ops" },
    });
  });
});

describe("user lookups through the features routes", () => {
  it("grants by email and userId, lists grants with users, and searches people", async () => {
    vi.stubEnv("OPS_API_SECRET", OPS_SECRET);
    const t = deployment();
    const ada = await signedIn(t, "ada@example.com");
    const grace = await signedIn(t, "grace@example.com");

    const byEmail = await asOps(t, "/features/grant", {
      body: { key: "synced-workspaces", email: "  ADA@Example.com " },
    });
    expect(byEmail.status).toBe(200);
    expect(await byEmail.json()).toMatchObject({
      changed: true,
      grant: {
        userId: ada.userId,
        key: "synced-workspaces",
        source: "granted",
        decidedBy: "token:ops",
      },
    });

    const byId = await asOps(t, "/features/grant", {
      body: { key: "workspace-directory", userId: grace.userId },
    });
    expect(byId.status).toBe(200);
    expect(await byId.json()).toMatchObject({
      changed: true,
      grant: { userId: grace.userId, key: "workspace-directory" },
    });

    expect(await data(await ada.call("/flags"))).toEqual({
      available: true,
      flags: { "synced-workspaces": "on" },
    });
    expect(await data(await grace.call("/flags"))).toEqual({
      available: true,
      flags: { "workspace-directory": "on" },
    });

    const grants = await asOps(t, "/features/grants?key=synced-workspaces");
    expect(grants.status).toBe(200);
    expect(await grants.json()).toMatchObject({
      total: 1,
      grants: [
        {
          userId: ada.userId,
          key: "synced-workspaces",
          user: { id: ada.userId, email: "ada@example.com", name: "First Registrant" },
        },
      ],
    });

    const people = await asOps(t, "/features/people?q=ada");
    expect(people.status).toBe(200);
    expect(await people.json()).toEqual({
      people: [{ id: ada.userId, email: "ada@example.com", name: "First Registrant" }],
    });

    const nobody = await asOps(t, "/features/grant", {
      body: { key: "synced-workspaces", email: "nobody@example.com" },
    });
    expect(nobody.status).toBe(404);
    expect(await nobody.json()).toMatchObject({ code: "USER_NOT_FOUND" });
  });

  it("returns USER_LOOKUP_FAILED when a people search times out", async () => {
    vi.stubEnv("OPS_API_SECRET", OPS_SECRET);
    const t = deployment();
    const filler = Array.from({ length: SEARCH_PAGE_SIZE }, (_, i): [string, string] => [
      `a${String(i).padStart(4, "0")}@fill.test`,
      "Filler",
    ]);
    await seedUsers(t, [["z@late.test", "Late"], ...filler]);
    let now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => (now += SEARCH_DEADLINE_MS));

    const response = await asOps(t, "/features/people?q=late");

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: "USER_LOOKUP_FAILED",
      message: "Kaipu could not be searched. Try again.",
    });
    expect(network.logs.join("\n")).toContain(`gave up after ${SEARCH_DEADLINE_MS} ms`);
  });

  it("chunks grants user lookups in batches of 100", async () => {
    vi.stubEnv("OPS_API_SECRET", OPS_SECRET);
    const t = deployment();
    const people = Array.from({ length: 101 }, (_, i): [string, string] => [
      `person${String(i).padStart(3, "0")}@example.com`,
      `Person ${i}`,
    ]);
    const ids = await seedUsers(t, people);
    await t.run(async (ctx) => {
      for (const userId of ids) {
        await ctx.runMutation(components.adminKit.store.write, {
          op: "create",
          model: "featureGrant",
          data: {
            userId,
            key: "library-sweep",
            source: "granted",
            decidedBy: "ops",
            createdAt: Date.now(),
          },
        });
      }
    });

    const response = await asOps(t, "/features/grants?key=library-sweep&limit=200");

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      total: number;
      grants: Array<{ user: { id: string; email: string } | null }>;
    };
    expect(body.total).toBe(101);
    expect(body.grants).toHaveLength(101);
    expect(body.grants.every((grant) => grant.user !== null)).toBe(true);
    expect(new Set(body.grants.map((grant) => grant.user!.id))).toEqual(new Set(ids));
  });
});
