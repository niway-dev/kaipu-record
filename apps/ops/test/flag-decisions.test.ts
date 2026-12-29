import { createExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { FlagDecisions } from "../src/worker";
import { accessJwt, call, cookiesOf, OPERATOR, ORIGIN, resetDb, testEnv } from "./helpers";

const read = () => new FlagDecisions(createExecutionContext(), testEnv).read();

/** Saves a mode the way the panel does, so a change in how the kit stores it fails here. */
async function setMode(key: string, mode: "on" | "off" | "targeted") {
  const jwt = await accessJwt(OPERATOR);
  const session = await call("/api/auth/cf-access/session", {
    method: "POST",
    jwt,
    headers: { origin: ORIGIN },
  });
  const res = await call("/api/auth/features/set-state", {
    method: "POST",
    jwt,
    cookie: cookiesOf(session),
    headers: { origin: ORIGIN },
    body: { key, mode, optInAllowed: false },
  });
  expect(res.status).toBe(200);
}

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
