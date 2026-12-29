import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  binding: undefined as { read: () => Promise<unknown> } | undefined,
}));

vi.mock("../../env", () => ({
  get opsFlags() {
    return state.binding;
  },
}));

const { flagsRouter } = await import("./flags.router");
const handler = new OpenAPIHandler(flagsRouter);

/** Signed out on purpose: no cookie and no bearer token. */
async function getFlags() {
  const { response } = await handler.handle(new Request("https://api.test/api/v1/flags"), {
    prefix: "/api/v1",
    context: { headers: new Headers() },
  });
  return { status: response?.status, body: await response?.json() };
}

const noDecision = { status: 200, body: { data: { available: false, flags: {} }, error: null } };

describe("GET /flags", () => {
  beforeEach(() => {
    state.binding = undefined;
    vi.restoreAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("returns what ops decided to a signed-out client", async () => {
    state.binding = { read: async () => ({ "synced-workspaces": "on", other: "off" }) };
    expect(await getFlags()).toEqual({
      status: 200,
      body: {
        data: { available: true, flags: { "synced-workspaces": "on", other: "off" } },
        error: null,
      },
    });
  });

  it("accepts the disposer Workers RPC adds to every returned object", async () => {
    state.binding = {
      read: async () =>
        Object.defineProperty({ "synced-workspaces": "off" }, Symbol.dispose, { value: () => {} }),
    };
    expect((await getFlags()).body).toEqual({
      data: { available: true, flags: { "synced-workspaces": "off" } },
      error: null,
    });
  });

  it("answers no decision without the binding", async () => {
    expect(await getFlags()).toEqual(noDecision);
  });

  it("answers no decision when ops throws", async () => {
    state.binding = {
      read: async () => {
        throw new Error("ops is down");
      },
    };
    expect(await getFlags()).toEqual(noDecision);
    // The name only: an internal error message must not reach the logs.
    expect(vi.mocked(console.error).mock.calls).toEqual([["flags: ops read failed", "Error"]]);
  });

  it("answers no decision when ops sends a value it should not", async () => {
    state.binding = { read: async () => ({ "synced-workspaces": "targeted" }) };
    expect(await getFlags()).toEqual(noDecision);
  });
});
