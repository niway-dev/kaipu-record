// @vitest-environment node
import { CLIENT_ADDRESS_HEADER, PROXY_SECRET_HEADER } from "@kaipu/domain/constants";
import { beforeEach, describe, expect, it, vi } from "vitest";

const start = vi.hoisted(() => vi.fn(async () => new Response("the website")));

// TanStack Start's entry is built from the app's routes by its Vite plugin.
vi.mock("@tanstack/react-start/server-entry", () => ({
  default: { fetch: start },
  createServerEntry: <T>(entry: T) => entry,
}));
vi.mock("@/env/server", () => ({
  env: { KAIPU_API_URL: "https://cloud.convex.site", WEB_PROXY_SECRET: "s".repeat(32) },
}));

const { default: server } = await import("./server");

const passed = vi.fn(async (_request: Request) => new Response("the cloud"));

const ask = (path: string, init?: RequestInit) =>
  server.fetch(new Request(`https://kaipu.app${path}`, init));

beforeEach(() => {
  start.mockClear();
  passed.mockClear();
  vi.stubGlobal("fetch", passed);
});

describe("paths passed to Kaipu Cloud", () => {
  it.each([
    "/api/auth/get-session",
    "/api/auth/callback/google?code=1",
    "/api/v1/assets?limit=5",
    "/.well-known/kaipu.json",
    "/auth",
    "/auth/login",
    "/auth/desktop/done",
    "/videos",
    "/videos/abc",
    "/account",
    "/account/storage",
    "/app-assets/index-abc123.js",
  ])("passes GET %s", async (path) => {
    expect(await (await ask(path)).text()).toBe("the cloud");
    expect(passed.mock.calls[0]![0].url).toBe(`https://cloud.convex.site${path}`);
    expect(start).not.toHaveBeenCalled();
  });

  it.each(["POST", "PUT", "PATCH", "DELETE", "OPTIONS"])(
    "passes %s to the API and to auth",
    async (method) => {
      await ask("/api/v1/assets/1", { method });
      await ask("/api/auth/sign-out", { method });
      expect(passed).toHaveBeenCalledTimes(2);
    },
  );

  it("passes HEAD to pages", async () => {
    await ask("/videos", { method: "HEAD" });
    expect(passed).toHaveBeenCalledOnce();
  });

  it.each(["/auth/login", "/videos", "/account", "/.well-known/kaipu.json", "/app-assets/a.js"])(
    "leaves POST %s to the website",
    async (path) => {
      expect(await (await ask(path, { method: "POST" })).text()).toBe("the website");
      expect(passed).not.toHaveBeenCalled();
    },
  );

  it("sends the visitor's address with the secret", async () => {
    await ask("/api/auth/get-session", { headers: { "cf-connecting-ip": "203.0.113.9" } });
    const headers = passed.mock.calls[0]![0].headers;
    expect(headers.get(CLIENT_ADDRESS_HEADER)).toBe("203.0.113.9");
    expect(headers.get(PROXY_SECRET_HEADER)).toBe("s".repeat(32));
  });
});

describe("caching", () => {
  const fromBackend = (cacheControl?: string) =>
    passed.mockImplementationOnce(
      async () =>
        new Response("the cloud", {
          headers: cacheControl ? { "cache-control": cacheControl } : {},
        }),
    );

  it.each([
    ["/api/auth/get-session", undefined],
    ["/api/auth/list-sessions", "public, max-age=60"],
    ["/api/v1/assets", undefined],
    ["/api/v1/assets", "public, max-age=60"],
  ])("never lets %s be kept, whatever the backend says (%s)", async (path, upstream) => {
    fromBackend(upstream);
    expect((await ask(path)).headers.get("cache-control")).toBe("private, no-store");
  });

  it("covers an unreachable backend's answer", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    passed.mockRejectedValueOnce(new Error("down"));
    const response = await ask("/api/auth/get-session");
    expect(response.status).toBe(502);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });

  it.each([
    ["/app-assets/index-abc123.js", "public, max-age=31536000, immutable"],
    ["/.well-known/kaipu.json", "public, max-age=300"],
    ["/videos", "public, max-age=0, must-revalidate"],
  ])("leaves %s as the backend set it", async (path, upstream) => {
    fromBackend(upstream);
    expect((await ask(path)).headers.get("cache-control")).toBe(upstream);
  });
});

describe("paths the website keeps", () => {
  it.each([
    "/",
    "/features",
    "/legal/privacy-policy",
    "/authors",
    "/videosX",
    "/accounts",
    "/app-assetsX/a.js",
    "/assets/index.js",
    "/.well-known/security.txt",
    "/api/other",
    "/api/authx",
    "/ops",
    "/ops/v1/users",
    "/videos/../ops/v1/users",
  ])("never passes %s", async (path) => {
    expect(await (await ask(path)).text()).toBe("the website");
    expect(passed).not.toHaveBeenCalled();
  });
});
