// @vitest-environment node
import { CLIENT_ADDRESS_HEADER, PROXY_SECRET_HEADER } from "@kaipu/domain/constants";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const incoming = vi.hoisted(() => ({ request: new Request("https://kaipu.app/") }));

vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => ({ handler: <T>(handle: T) => handle }),
}));
vi.mock("@tanstack/react-start/server", () => ({ getRequest: () => incoming.request }));
vi.mock("@/env/server", () => ({
  env: { KAIPU_API_URL: "https://cloud.convex.site", WEB_PROXY_SECRET: "s".repeat(32) },
}));

const { getAuthSession } = await import("./get-auth-session");

const passed = vi.fn(async (_request: Request) =>
  Response.json({
    session: { token: "secret-token", ipAddress: "203.0.113.9" },
    user: { id: "u1", email: "owner@example.com" },
  }),
);

const visit = (url: string, headers: Record<string, string> = { cookie: "a=1" }) => {
  incoming.request = new Request(url, {
    headers: { "cf-connecting-ip": "203.0.113.9", ...headers },
  });
  return getAuthSession();
};

beforeEach(() => {
  passed.mockClear();
  vi.stubGlobal("fetch", passed);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("getAuthSession", () => {
  it("returns the user's id and nothing else of the session", async () => {
    expect(await visit("https://kaipu.app/")).toStrictEqual({ user: { id: "u1" } });
  });

  it("returns null when there is no session", async () => {
    passed.mockResolvedValueOnce(Response.json(null));
    expect(await visit("https://kaipu.app/")).toBeNull();
  });

  it("asks nothing without a cookie", async () => {
    expect(await visit("https://kaipu.app/", {})).toBeNull();
    expect(passed).not.toHaveBeenCalled();
  });

  it("asks Kaipu Cloud with the visitor's address", async () => {
    await visit("https://kaipu.app/");
    const sent = passed.mock.calls[0]![0];
    expect(sent.url).toBe("https://cloud.convex.site/api/auth/get-session");
    expect(sent.headers.get(CLIENT_ADDRESS_HEADER)).toBe("203.0.113.9");
    expect(sent.headers.get(PROXY_SECRET_HEADER)).toBe("s".repeat(32));
  });

  it("sends no proxy headers from a Version URL", async () => {
    await visit("https://v-kaipu-web.example.workers.dev/");
    const sent = passed.mock.calls[0]![0];
    expect(sent.headers.get(CLIENT_ADDRESS_HEADER)).toBeNull();
    expect(sent.headers.get(PROXY_SECRET_HEADER)).toBeNull();
  });
});
