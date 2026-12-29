import { createExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { FlagDecisions } from "../src/worker";
import type { Env } from "../src/worker";
import { accessJwt, call, cookiesOf, OPERATOR, ORIGIN, resetDb, testEnv } from "./helpers";

const read = (userId?: string) => new FlagDecisions(createExecutionContext(), testEnv).read(userId);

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

  it("has no HTTP handler", () => {
    expect("fetch" in FlagDecisions.prototype).toBe(false);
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

  it("still lists and removes people when the API cannot be asked", async () => {
    await grantAna();
    const down = () => Promise.reject(new Error("down"));
    const broken = { KAIPU_USERS: { findByEmail: down, findByIds: down } };
    for (const env of [broken, { KAIPU_USERS: undefined }]) {
      const res = await panel(`grants?key=${KEY}`, undefined, env);
      expect(res.status).toBe(200);
      expect(await peopleIn(res)).toEqual([
        expect.objectContaining({ userId: "kaipu-ana", user: null }),
      ]);
    }
    const removed = await panel("revoke", { key: KEY, userId: "kaipu-ana" }, broken);
    expect(removed.status).toBe(200);
  });
});
