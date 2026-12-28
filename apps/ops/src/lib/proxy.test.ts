import { describe, expect, it, vi } from "vitest";
import { createOpsProxy } from "./proxy.server";

function setup(init: ResponseInit & { body?: string } = {}) {
  const fetchFn = vi.fn(async (_request: Request) => new Response(init.body ?? "ok", init));
  return { fetchFn, proxy: createOpsProxy(fetchFn) };
}

describe("ops auth proxy", () => {
  const allowed = [
    ["POST", "/api/auth/sign-in/email"],
    ["POST", "/api/auth/sign-out"],
    ["GET", "/api/auth/get-session"],
    ["GET", "/api/auth/features/config"],
    ["GET", "/api/auth/features/list"],
    ["GET", "/api/auth/features/stats"],
    ["POST", "/api/auth/features/set-state"],
    ["POST", "/api/auth/features/grant"],
    ["POST", "/api/auth/features/revoke"],
    ["GET", "/api/auth/features/grants"],
  ] as const;

  it.each(allowed)("forwards %s %s to the API with no-store", async (method, path) => {
    const { fetchFn, proxy } = setup();
    const response = await proxy(new Request(`https://ops.kaipu.app${path}`, { method }));
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn.mock.calls[0]![0].url).toBe(`http://localhost:3000${path}`);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("ok");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it.each(allowed)(
    "rejects the wrong method on %s %s with 404 and no-store",
    async (method, path) => {
      const wrong = method === "GET" ? "POST" : "GET";
      const { fetchFn, proxy } = setup();
      const response = await proxy(new Request(`https://ops.kaipu.app${path}`, { method: wrong }));
      expect(response.status).toBe(404);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(fetchFn).not.toHaveBeenCalled();
    },
  );

  it("rejects an unsupported method on an allowed path", async () => {
    const { fetchFn, proxy } = setup();
    const response = await proxy(
      new Request("https://ops.kaipu.app/api/auth/features/config", { method: "DELETE" }),
    );
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it.each([
    ["POST", "/api/auth/sign-up/email"],
    ["GET", "/api/auth/features/me"],
    ["POST", "/api/auth/features/opt-in"],
    ["GET", "/api/auth/features/labs"],
    ["POST", "/api/auth/sign-in/email/"],
    ["GET", "/api/auth/features/config/"],
    ["POST", "/api/auth/%73ign-in/email"],
    ["POST", "/api/auth/sign-in/%65mail"],
    ["GET", "/api/auth/features%2Fconfig"],
    ["GET", "/api/auth/features/config/../me"],
    ["POST", "/api/auth//sign-in/email"],
    ["POST", "/api/auth/Sign-In/email"],
    ["GET", "/api/auth/Features/config"],
  ])("rejects %s %s with 404 and no-store", async (method, path) => {
    const { fetchFn, proxy } = setup();
    const response = await proxy(new Request(`https://ops.kaipu.app${path}`, { method }));
    expect(response.status).toBe(404);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("forwards the Access token, cookies and query untouched", async () => {
    const { fetchFn, proxy } = setup();
    await proxy(
      new Request(
        "https://ops.kaipu.app/api/auth/features/grants?key=synced-workspaces&limit=100",
        {
          headers: {
            "cf-access-jwt-assertion": "access-token",
            cookie: "better-auth.session_token=session-value",
          },
        },
      ),
    );
    const forwarded = fetchFn.mock.calls[0]![0];
    expect(forwarded.url).toBe(
      "http://localhost:3000/api/auth/features/grants?key=synced-workspaces&limit=100",
    );
    expect(forwarded.headers.get("cf-access-jwt-assertion")).toBe("access-token");
    expect(forwarded.headers.get("cookie")).toBe("better-auth.session_token=session-value");
  });

  it("overwrites a backend Cache-Control with no-store", async () => {
    const { proxy } = setup({ headers: { "cache-control": "public, max-age=60" } });
    const response = await proxy(new Request("https://ops.kaipu.app/api/auth/features/config"));
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("keeps no-store on a backend failure", async () => {
    const proxy = createOpsProxy(async () => {
      throw new Error("binding down");
    });
    const response = await proxy(new Request("https://ops.kaipu.app/api/auth/features/config"));
    expect(response.status).toBe(500);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });
});
