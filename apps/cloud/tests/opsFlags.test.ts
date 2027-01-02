/** `GET /api/v1/flags`: what ops decided, read directly from the Admin Kit component. */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { components } from "../convex/_generated/api";
import type { ActionCtx } from "../convex/_generated/server";
import { readOpsFlags } from "../convex/lib/opsFlags";
import { api, data, signedIn } from "./apiClient";
import { deployment, network, setupTestDeployment, type Deployment } from "./helpers";

setupTestDeployment();

const NONE = { available: false, flags: {} };

beforeEach(() => {
  vi.stubEnv("OPS_API_SECRET", "");
});

async function saveState(
  t: Deployment,
  key: string,
  mode: "on" | "off" | "targeted",
  optInAllowed = false,
) {
  await t.run(async (ctx) => {
    await ctx.runMutation(components.adminKit.store.write, {
      op: "create",
      model: "featureState",
      data: { key, mode, optInAllowed, updatedBy: "ops", updatedAt: Date.now() },
    });
  });
}

async function grant(
  t: Deployment,
  userId: string,
  key: string,
  source: "granted" | "opt-in" = "granted",
) {
  await t.run(async (ctx) => {
    await ctx.runMutation(components.adminKit.store.write, {
      op: "create",
      model: "featureGrant",
      data: { userId, key, source, decidedBy: "ops", createdAt: Date.now() },
    });
  });
}

describe("flags read directly from the component", () => {
  it("maps on and off, omits targeted, unsaved and unregistered keys, and calls no network", async () => {
    const t = deployment();
    await saveState(t, "synced-workspaces", "on");
    await saveState(t, "workspace-directory", "off");
    await saveState(t, "cloud-uploads", "targeted");
    await saveState(t, "not-a-flag", "on");

    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const response = await api(t, "/flags");

    expect(await data(response)).toEqual({
      available: true,
      flags: { "synced-workspaces": "on", "workspace-directory": "off" },
    });
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(network.logs.join("\n")).not.toContain("flags: read failed");
  });

  it("adds a grant for that person only, and saves off over a grant", async () => {
    const t = deployment();
    const ada = await signedIn(t, "ada@example.com");
    const grace = await signedIn(t, "grace@example.com");
    await grant(t, ada.userId, "synced-workspaces");
    await grant(t, grace.userId, "workspace-directory");

    expect(await data(await api(t, "/flags"))).toEqual({ available: true, flags: {} });
    expect(await data(await ada.call("/flags"))).toEqual({
      available: true,
      flags: { "synced-workspaces": "on" },
    });
    expect(await data(await ada.browserCall("/flags"))).toEqual({
      available: true,
      flags: { "synced-workspaces": "on" },
    });
    expect(await data(await grace.call("/flags"))).toEqual({
      available: true,
      flags: { "workspace-directory": "on" },
    });

    await saveState(t, "synced-workspaces", "off");
    expect(await data(await ada.call("/flags"))).toEqual({
      available: true,
      flags: { "synced-workspaces": "off" },
    });

    await saveState(t, "workspace-directory", "on");
    expect(await data(await grace.call("/flags"))).toEqual({
      available: true,
      flags: { "synced-workspaces": "off", "workspace-directory": "on" },
    });
  });

  it("does not count opt-in grants or unregistered grants, and drops the user after sign-out", async () => {
    const t = deployment();
    const ada = await signedIn(t, "ada@example.com");
    await grant(t, ada.userId, "synced-workspaces", "opt-in");
    await grant(t, ada.userId, "not-a-flag");

    expect(await data(await ada.call("/flags"))).toEqual({ available: true, flags: {} });

    await grant(t, ada.userId, "library-sweep");
    expect(await data(await ada.call("/flags"))).toEqual({
      available: true,
      flags: { "library-sweep": "on" },
    });

    await ada.client.call("/sign-out", { body: {} });
    expect(await data(await ada.call("/flags"))).toEqual({ available: true, flags: {} });
  });

  it("answers unavailable without logging details when the session cannot be read", async () => {
    const t = deployment();

    const answer = await t.run((ctx) =>
      readOpsFlags(ctx as unknown as ActionCtx, async () => {
        throw new Error("session failed for secret-user");
      }),
    );

    expect(answer).toEqual(NONE);
    expect(network.logs.join("\n")).not.toContain("secret-user");
  });

  it("answers unavailable when the component read fails", async () => {
    const failing = {
      runQuery: async () => {
        throw new Error("store down for secret-user");
      },
    } as unknown as ActionCtx;

    expect(await readOpsFlags(failing, async () => undefined)).toEqual(NONE);
    expect(network.logs.join("\n")).toContain("flags: read failed Error");
    expect(network.logs.join("\n")).not.toContain("secret-user");
  });
});
