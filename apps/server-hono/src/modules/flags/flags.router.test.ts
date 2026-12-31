import { OpenAPIHandler } from "@orpc/openapi/fetch";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  binding: undefined as { read: (userId?: string) => Promise<unknown> } | undefined,
  getSession: vi.fn<() => Promise<{ user: { id: string } } | null>>(),
}));

vi.mock("../../lib/auth", () => ({ auth: { api: { getSession: state.getSession } } }));

vi.mock("../../env", () => ({
  get opsFlags() {
    return state.binding;
  },
}));

const { flagsRouter } = await import("./flags.router");
const handler = new OpenAPIHandler(flagsRouter);

/** Signed out by default: no cookie and no bearer token. */
async function getFlags(headers: Record<string, string> = {}) {
  const { response } = await handler.handle(new Request("https://api.test/api/v1/flags"), {
    prefix: "/api/v1",
    context: { headers: new Headers(headers) },
  });
  return { status: response?.status, body: await response?.json() };
}

const noDecision = { status: 200, body: { data: { available: false, flags: {} }, error: null } };

describe("GET /flags", () => {
  beforeEach(() => {
    state.binding = undefined;
    state.getSession.mockReset();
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

  it("asks ops about the signed-in user", async () => {
    const read = vi.fn(async () => ({ "synced-workspaces": "on" }));
    state.binding = { read };
    state.getSession.mockResolvedValue({ user: { id: "user-1" } });
    expect((await getFlags({ authorization: "Bearer token" })).body).toEqual({
      data: { available: true, flags: { "synced-workspaces": "on" } },
      error: null,
    });
    expect(read).toHaveBeenCalledWith("user-1");
  });

  it("asks about nobody when signed out or when the session is gone", async () => {
    const read = vi.fn(async () => ({}));
    state.binding = { read };
    await getFlags();
    expect(state.getSession).not.toHaveBeenCalled();
    state.getSession.mockResolvedValue(null);
    await getFlags({ cookie: "session=expired" });
    expect(read.mock.calls).toEqual([[undefined], [undefined]]);
  });

  it("answers no decision when the session cannot be checked", async () => {
    state.binding = { read: async () => ({ "synced-workspaces": "on" }) };
    state.getSession.mockRejectedValue(new Error("database is down"));
    expect(await getFlags({ authorization: "Bearer token" })).toEqual(noDecision);
  });
});
