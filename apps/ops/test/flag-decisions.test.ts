import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFlagDecisions } from "../src/flag-decisions";
import type { Env } from "../src/worker";
import { api, API_SECRET, API_URL } from "./fake-api";
import {
  accessJwt,
  call,
  cookiesOf,
  expectSecurityHeaders,
  OPERATOR,
  ORIGIN,
  resetDb,
  testEnv,
} from "./helpers";

const read = (userId?: string) => readFlagDecisions(testEnv.DB, userId);

const PATH = "/internal/flag-decisions";
const bearer = { authorization: `Bearer ${API_SECRET}` };

/** Acts the way the panel does, so a change in how the kit stores it fails here. */
async function panel(path: string, body?: unknown, env?: Partial<Env>) {
  const jwt = await accessJwt(OPERATOR);
  const session = await call("/api/auth/cf-access/session", {
    method: "POST",
    jwt,
    headers: { origin: ORIGIN },
  });
  return call(`/api/auth/features/${path}`, {
    method: body ? "POST" : "GET",
    jwt,
    cookie: cookiesOf(session),
    headers: { origin: ORIGIN },
    body,
    env,
  });
}

async function setMode(key: string, mode: "on" | "off" | "targeted") {
  const res = await panel("set-state", { key, mode, optInAllowed: false });
  expect(res.status).toBe(200);
}

const KEY = "synced-workspaces";
const grantAna = () => panel("grant", { key: KEY, email: "ana@example.com" });
const peopleIn = async (res: Response) =>
  ((await res.json()) as { grants: { userId: string; user: { email: string } | null }[] }).grants;

describe("FlagDecisions", () => {
  beforeEach(resetDb);

  it("decides nothing before a switch is saved", async () => {
    expect(await read()).toEqual({});
  });

  it("reports On and Off as saved in the panel", async () => {
    await setMode("synced-workspaces", "on");
    await setMode("workspace-directory", "off");
    expect(await read()).toEqual({ "synced-workspaces": "on", "workspace-directory": "off" });
  });

  it("stops deciding when a switch goes back to Targeted", async () => {
    await setMode("synced-workspaces", "on");
    await setMode("synced-workspaces", "targeted");
    expect(await read()).toEqual({});
  });

  it("ignores stored flags the registry no longer has", async () => {
    await testEnv.DB.prepare(
      `insert into "featureState" ("id", "key", "mode", "optInAllowed", "updatedAt")
       values ('old', 'retired-flag', 'on', 0, '2026-01-01T00:00:00.000Z')`,
    ).run();
    expect(await read()).toEqual({});
  });
});

describe("GET /internal/flag-decisions", () => {
  beforeEach(resetDb);

  it("answers the secret without an Access JWT, for one person or nobody", async () => {
    await grantAna();
    await setMode("workspace-directory", "off");

    for (const [query, flags] of [
      ["?userId=kaipu-ana", { [KEY]: "on", "workspace-directory": "off" }],
      ["?userId=kaipu-bea", { "workspace-directory": "off" }],
      ["", { "workspace-directory": "off" }],
    ] as const) {
      const res = await call(`${PATH}${query}`, { headers: bearer });
      expect(res.status, query).toBe(200);
      expect(await res.json()).toEqual(flags);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expectSecurityHeaders(res);
    }
  });

  it("refuses a missing or wrong bearer, even from a signed-in operator", async () => {
    const jwt = await accessJwt(OPERATOR);
    for (const authorization of [
      "",
      "Bearer ",
      "Bearer wrong",
      `Bearer ${API_SECRET}x`,
      `Bearer ${API_SECRET.slice(0, -1)}`,
      API_SECRET,
    ]) {
      for (const access of [undefined, jwt]) {
        const res = await call(PATH, {
          headers: authorization ? { authorization } : {},
          ...(access ? { jwt: access } : {}),
        });
        expect(res.status, authorization).toBe(401);
        expect(await res.json()).toEqual({ error: "unauthorized" });
        expect(res.headers.get("cache-control")).toBe("no-store");
        expect(res.headers.get("www-authenticate")).toBe("Bearer");
      }
    }
  });

  it("skips Access for that method and path only", async () => {
    for (const [method, path] of [
      ["POST", PATH],
      ["HEAD", PATH],
      ["DELETE", PATH],
      ["OPTIONS", PATH],
      ["GET", `${PATH}/`],
      ["GET", `${PATH}/x`],
      ["GET", `/${PATH}`],
      ["GET", "/internal//flag-decisions"],
      ["GET", "/internal%2Fflag-decisions"],
      ["GET", "/internal/flag%2Ddecisions"],
      ["GET", "/INTERNAL/flag-decisions"],
      ["GET", "/internal/"],
      ["GET", `/api${PATH}`],
    ] as const) {
      const res = await call(path, { method, headers: bearer });
      expect(res.status, `${method} ${path}`).toBe(401);
      if (method !== "HEAD") {
        expect(await res.json(), path).toEqual({ error: "access_jwt_required" });
      }
    }
  });

  it("does not exist to the API without a secret of 32 characters", async () => {
    const complained = vi.spyOn(console, "error").mockImplementation(() => {});
    const short = "x".repeat(31);
    for (const OPS_API_SECRET of [undefined, "", short, short]) {
      const res = await call(PATH, {
        headers: { authorization: `Bearer ${OPS_API_SECRET}` },
        env: { OPS_API_SECRET },
      });
      expect(res.status, String(OPS_API_SECRET)).toBe(401);
      expect(await res.json()).toEqual({ error: "access_jwt_required" });
    }
    expect(complained).toHaveBeenCalledTimes(1);
    expect(complained.mock.calls.join()).not.toContain(short);
  });

  it("says it is unavailable, and logs no user id, when the database fails", async () => {
    const complained = vi.spyOn(console, "error").mockImplementation(() => {});
    const DB = {
      prepare: () => ({ bind: () => ({}) }),
      batch: () => Promise.reject(new Error("kaipu-ana")),
    } as unknown as D1Database;

    const res = await call(`${PATH}?userId=kaipu-ana`, { headers: bearer, env: { DB } });

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "unavailable" });
    expect(complained.mock.calls.join()).not.toContain("kaipu-ana");
  });
});

describe("Manage people", () => {
  beforeEach(resetDb);

  it("turns the feature on only for the Kaipu account that was added", async () => {
    expect((await grantAna()).status).toBe(200);
    expect(await read("kaipu-ana")).toEqual({ [KEY]: "on" });
    expect(await read("kaipu-bea")).toEqual({});
    expect(await read()).toEqual({});
  });

  it("keeps the person's access under Targeted, and lets On and Off win over it", async () => {
    await grantAna();
    await setMode(KEY, "targeted");
    expect(await read("kaipu-ana")).toEqual({ [KEY]: "on" });
    await setMode(KEY, "off");
    expect(await read("kaipu-ana")).toEqual({ [KEY]: "off" });
    await setMode(KEY, "on");
    expect(await read("kaipu-bea")).toEqual({ [KEY]: "on" });
  });

  it("stops deciding for someone who was removed", async () => {
    await grantAna();
    expect((await panel("revoke", { key: KEY, userId: "kaipu-ana" })).status).toBe(200);
    expect(await read("kaipu-ana")).toEqual({});
  });

  it("refuses an email with no Kaipu account, the operator's own included", async () => {
    for (const email of ["nobody@example.com", OPERATOR]) {
      expect((await panel("grant", { key: KEY, email })).status).toBe(404);
    }
  });

  it("lists people by their Kaipu email", async () => {
    await grantAna();
    expect(await peopleIn(await panel(`grants?key=${KEY}`))).toEqual([
      expect.objectContaining({
        userId: "kaipu-ana",
        user: expect.objectContaining({ email: "ana@example.com" }),
      }),
    ]);
  });

  it.each<[string, Partial<Env>, (() => Promise<Response>)?]>([
    ["the network fails", {}, () => Promise.reject(new TypeError("down"))],
    ["the secret is refused", {}, async () => Response.json({}, { status: 401 })],
    ["the API fails", {}, async () => new Response("down", { status: 500 })],
    ["the answer is a login page", {}, async () => new Response("<html>")],
    ["the answer is a redirect", {}, async () => Response.redirect("https://login.test", 302)],
    ["the answer has another shape", {}, async () => Response.json({ users: [{ id: 1 }] })],
    ["no API address is set", { KAIPU_API_URL: "" }],
    ["no secret is set", { OPS_API_SECRET: undefined }],
    ["the address is not https", { KAIPU_API_URL: "http://api.test" }],
  ])("still lists and removes people when %s", async (_name, env, answer) => {
    await grantAna();
    const complained = vi.spyOn(console, "error").mockImplementation(() => {});
    api.answer = answer;

    const res = await panel(`grants?key=${KEY}`, undefined, env);

    expect(res.status).toBe(200);
    expect(await peopleIn(res)).toEqual([
      expect.objectContaining({ userId: "kaipu-ana", user: null }),
    ]);
    expect((await panel("revoke", { key: KEY, userId: "kaipu-ana" }, env)).status).toBe(200);
    expect(complained.mock.calls.join()).not.toContain("@");
  });

  it("asks the API with the secret, over POST, following no redirect", async () => {
    await grantAna();

    expect(api.asked).toHaveLength(1);
    const [{ route, body, init }] = api.asked as [(typeof api.asked)[number]];
    expect([route, body]).toEqual(["users.findByEmail", { email: "ana@example.com" }]);
    expect(init).toMatchObject({ method: "POST", redirect: "manual" });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("sends the secret to a bare https origin only", async () => {
    const complained = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const KAIPU_API_URL of [
      `${API_URL}?`,
      `${API_URL}#`,
      `${API_URL}?a=1`,
      `${API_URL}#a`,
      `${API_URL}/base`,
      "https://ada:hunter2@api.test",
      "http://api.test",
      "api.test",
    ]) {
      const config = await panel("config", undefined, { KAIPU_API_URL });
      expect(await config.json(), KAIPU_API_URL).toMatchObject({ peopleSearch: false });
    }
    expect(api.asked).toEqual([]);
    expect(complained.mock.calls.join()).not.toContain("hunter2");

    // A trailing slash or capitals are the same origin.
    const found = await panel("people?q=ana", undefined, { KAIPU_API_URL: "HTTPS://API.test/" });
    expect(found.status).toBe(200);
    expect(api.asked).toHaveLength(1);
  });

  it("names more people than one request may ask about", async () => {
    const insert = testEnv.DB.prepare(
      `insert into "featureGrant" ("id", "key", "userId", "source", "createdAt")
       values (?, ?, ?, 'granted', '2026-01-01T00:00:00.000Z')`,
    );
    await testEnv.DB.batch(
      Array.from({ length: 150 }, (_, i) => insert.bind(`g${i}`, KEY, `kaipu-${i}`)),
    );

    const res = await panel(`grants?key=${KEY}&limit=150`);

    expect(res.status).toBe(200);
    expect(await peopleIn(res)).toHaveLength(150);
    expect(api.asked.map((call) => (call.body.ids as string[]).length)).toEqual([100, 50]);
  });
});

describe("the people picker", () => {
  beforeEach(resetDb);

  const people = async (q: string, env?: Partial<Env>) => panel(`people?q=${q}`, undefined, env);

  it("is offered, and finds Kaipu accounts only", async () => {
    expect(await (await panel("config")).json()).toMatchObject({ peopleSearch: true });

    const found = await people("example");

    expect(found.status).toBe(200);
    // `operator@example.com` signs in to ops and is not one of them.
    expect(await found.json()).toEqual({
      people: [
        { id: "kaipu-ana", email: "ana@example.com", name: "Ana" },
        { id: "kaipu-bea", email: "bea@example.com", name: "Bea" },
      ],
    });
    expect(api.asked.map((call) => [call.route, call.body])).toEqual([
      ["users.search", { query: "example" }],
    ]);
  });

  it("adds the person chosen from it", async () => {
    const granted = await panel("grant", { key: KEY, userId: "kaipu-bea" });
    expect(granted.status).toBe(200);
    expect(await read("kaipu-bea")).toEqual({ [KEY]: "on" });
  });

  it("asks the API nothing for a single character", async () => {
    expect((await people("a")).status).toBe(400);
    expect(api.asked).toEqual([]);
  });

  it("says the search failed rather than that nobody matched", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    api.answer = async () => Response.json({}, { status: 401 });

    const res = await people("ana");

    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({
      code: "USER_LOOKUP_FAILED",
      message: "Kaipu could not be searched. Try again.",
    });
  });

  it("is not offered without the link, rather than searching ops' own users", async () => {
    const env = { OPS_API_SECRET: undefined };

    expect(await (await panel("config", undefined, env)).json()).toMatchObject({
      peopleSearch: false,
    });
    expect((await people("operator", env)).status).toBe(400);
    expect(api.asked).toEqual([]);
  });
});
