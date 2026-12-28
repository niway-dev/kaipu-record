// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { createProxyHandler } from "@kaipu/infra-cloudflare";

function makeProxy(upstream: () => Response | Promise<Response>, forwardedHeaders = true) {
  const fetchFn = vi.fn(async (_request: Request) => upstream());
  const proxy = createProxyHandler({
    backendUrl: "https://api.internal",
    fetchFn,
    forwardedHeaders,
    logPrefix: "auth-proxy",
  });
  return { proxy, fetchFn };
}

function withCookies(cookies: string[], extra: Record<string, string> = {}) {
  const headers = new Headers(extra);
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response("{}", { status: 200, headers });
}

describe("auth proxy", () => {
  it("strips Domain from every Set-Cookie so the cookies bind to the web domain", async () => {
    const { proxy } = makeProxy(() =>
      withCookies([
        "session=abc; Domain=api.kaipu.app; Path=/; HttpOnly; Secure; SameSite=Lax",
        "csrf=xyz; Path=/; domain=.kaipu.app; Secure",
      ]),
    );

    const response = await proxy(new Request("https://kaipu.app/api/auth/sign-in/email"));

    expect(response.headers.getSetCookie()).toEqual([
      "session=abc; Path=/; HttpOnly; Secure; SameSite=Lax",
      "csrf=xyz; Path=/; Secure",
    ]);
  });

  it("leaves cookies without a Domain attribute untouched", async () => {
    const { proxy } = makeProxy(() => withCookies(["a=1; Path=/; HttpOnly"]));
    const response = await proxy(new Request("https://kaipu.app/api/auth/get-session"));
    expect(response.headers.getSetCookie()).toEqual(["a=1; Path=/; HttpOnly"]);
  });

  it("never exposes the bearer token header to page JS", async () => {
    const { proxy } = makeProxy(() =>
      withCookies([], {
        "set-auth-token": "secret",
        "access-control-expose-headers": "set-auth-token, x-keep",
      }),
    );
    const response = await proxy(new Request("https://kaipu.app/api/auth/sign-in/email"));
    expect(response.headers.get("set-auth-token")).toBeNull();
    expect(response.headers.get("access-control-expose-headers")).toBe("x-keep");
  });

  it("forwards the public host and protocol, keeping path, query, method and body", async () => {
    const { proxy, fetchFn } = makeProxy(() => new Response("ok"));

    await proxy(
      new Request("https://kaipu.app/api/auth/callback/google?code=1", {
        method: "POST",
        body: "payload",
      }),
    );

    const sent = fetchFn.mock.calls[0]![0];
    expect(sent.url).toBe("https://api.internal/api/auth/callback/google?code=1");
    expect(sent.method).toBe("POST");
    expect(await sent.text()).toBe("payload");
    expect(sent.headers.get("x-forwarded-host")).toBe("kaipu.app");
    expect(sent.headers.get("x-forwarded-proto")).toBe("https");
  });

  it("does not add forwarded headers when disabled (the /api/v1 proxy)", async () => {
    const { proxy, fetchFn } = makeProxy(() => new Response("ok"), false);
    await proxy(new Request("https://kaipu.app/api/v1/me"));
    expect(fetchFn.mock.calls[0]![0].headers.get("x-forwarded-host")).toBeNull();
  });

  it("passes upstream status and body through, including errors", async () => {
    const { proxy } = makeProxy(
      () => new Response("nope", { status: 401, statusText: "Unauthorized" }),
    );
    const response = await proxy(new Request("https://kaipu.app/api/auth/get-session"));
    expect(response.status).toBe(401);
    expect(await response.text()).toBe("nope");
  });

  it("answers 500 without leaking the error when the backend is unreachable", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { proxy } = makeProxy(() => {
      throw new Error("service binding down");
    });

    const response = await proxy(new Request("https://kaipu.app/api/auth/get-session"));

    expect(response.status).toBe(500);
    expect(await response.text()).toBe("Internal Server Error");
    error.mockRestore();
  });
});
