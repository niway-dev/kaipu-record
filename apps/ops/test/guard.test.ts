import { afterEach, describe, expect, it, vi } from "vitest";
import { accessJwt, call, expectSecurityHeaders, OPERATOR, STRANGER } from "./helpers";
import { adminKit, api } from "./fake-api";

const GUARDED: [string, "GET" | "POST"][] = [
  ["/api/ops/session", "GET"],
  ["/api/ops/people/plan-history", "GET"],
  ["/api/admin-kit/people/list", "GET"],
  ["/api/admin-kit/features/config", "GET"],
  ["/api/admin-kit/features/set-state", "POST"],
  ["/api/anything", "GET"],
  ["/internal/flag-decisions", "GET"],
  ["/", "GET"],
  ["/assets/index.js", "GET"],
];

describe("Access JWT guard", () => {
  afterEach(() => vi.restoreAllMocks());

  const bad: [string, () => Promise<string | undefined>][] = [
    ["no JWT", async () => undefined],
    ["an expired JWT", () => accessJwt(OPERATOR, { expiresIn: -60 })],
    ["a JWT for another audience", () => accessJwt(OPERATOR, { aud: "other-aud" })],
    [
      "a JWT from another issuer",
      () => accessJwt(OPERATOR, { iss: "https://evil.cloudflareaccess.com" }),
    ],
    ["a JWT signed with another key", () => accessJwt(OPERATOR, { forged: true })],
    ["a JWT with no email claim", () => accessJwt(null)],
    ["a JWT with a whitespace-only email claim", () => accessJwt("   ")],
    ["a JWT with no expiry", () => accessJwt(OPERATOR, { noExp: true })],
    ["garbage instead of a JWT", async () => "not.a.jwt"],
  ];

  for (const [path, method] of GUARDED) {
    for (const [name, make] of bad) {
      it(`${method} ${path} answers 401 with ${name}`, async () => {
        const res = await call(path, { method, jwt: await make() });
        expect(res.status).toBe(401);
        expect(res.headers.get("content-type")).toContain("application/json");
        expect(await res.json()).toEqual({ error: "access_jwt_required" });
        expectSecurityHeaders(res);
        if (path.startsWith("/api/")) expect(res.headers.get("cache-control")).toBe("no-store");
      });
    }
  }

  const PANEL = { fetch: async () => new Response("<html>panel</html>") } as unknown as Fetcher;

  it("ignores the injected JWKS when OPS_ORIGIN is not a loopback http origin", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => Response.json({ keys: [] }));
    for (const url of [
      "https://ops.kaipu.app",
      "https://localhost:8787",
      "http://localhost.evil.com",
    ]) {
      const res = await call("/", {
        jwt: await accessJwt(OPERATOR),
        env: { ASSETS: PANEL, OPS_ORIGIN: url },
      });
      expect(res.status, url).toBe(401);
    }
    expect(
      fetchSpy.mock.calls.some(([input]) =>
        String(input instanceof Request ? input.url : input).endsWith("/cdn-cgi/access/certs"),
      ),
    ).toBe(true);
  });

  it("honours the injected JWKS on a loopback origin with any port", async () => {
    for (const url of ["http://localhost", "http://127.0.0.1:9999", "http://localhost:8787"]) {
      const res = await call("/", {
        jwt: await accessJwt(OPERATOR),
        env: { ASSETS: PANEL, OPS_ORIGIN: url },
      });
      expect(res.status, url).toBe(200);
    }
  });

  it("lets a valid JWT through to the static assets", async () => {
    let asked: string | undefined;
    const ASSETS = {
      fetch: async (r: Request) => {
        asked = new URL(r.url).pathname;
        return new Response("<html>panel</html>");
      },
    } as unknown as Fetcher;
    const res = await call("/", { jwt: await accessJwt(OPERATOR), env: { ASSETS } });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("<html>panel</html>");
    expect(asked).toBe("/");
    expectSecurityHeaders(res);
  });

  it("serves static assets to a signed-in non-operator so the page can show the refusal", async () => {
    const ASSETS = {
      fetch: async () => new Response("<html>panel</html>"),
    } as unknown as Fetcher;
    const res = await call("/", { jwt: await accessJwt(STRANGER), env: { ASSETS } });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("<html>panel</html>");
    expectSecurityHeaders(res);
  });

  it("refuses every /api/* route to a signed-in non-operator with their email", async () => {
    const ASSETS = { fetch: async () => new Response("x") } as unknown as Fetcher;
    const jwt = await accessJwt(STRANGER);
    for (const [method, path] of [
      ["GET", "/api/ops/session"],
      ["GET", "/api/ops/people/plan-history"],
      ["POST", "/api/ops/people/plan"],
      ["GET", "/api/admin-kit/people/list"],
      ["GET", "/api/admin-kit/features/config"],
      ["POST", "/api/admin-kit/features/set-state"],
      ["GET", "/api/admin-kit/waitlist/config"],
      ["GET", "/api/nope"],
    ] as const) {
      const res = await call(path, {
        method,
        jwt,
        env: { ASSETS },
        headers: { origin: "http://localhost:8787" },
      });
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(await res.json(), `${method} ${path}`).toEqual({
        error: "forbidden",
        email: STRANGER,
      });
      expect(res.headers.get("cache-control"), path).toBe("no-store");
      expectSecurityHeaders(res);
    }
    expect(api.asked).toEqual([]);
    expect(adminKit.asked).toEqual([]);
  });

  it("does not serve assets for an unknown /api path to a valid JWT as if it were the panel", async () => {
    let called = false;
    const ASSETS = {
      fetch: async () => ((called = true), new Response("x")),
    } as unknown as Fetcher;
    const res = await call("/api/nope", { jwt: await accessJwt(OPERATOR), env: { ASSETS } });
    expect(res.status).toBe(404);
    expect(called).toBe(false);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expectSecurityHeaders(res);
  });

  it("no longer has a special /internal/flag-decisions route", async () => {
    let called = false;
    const ASSETS = {
      fetch: async () => ((called = true), new Response("<html>panel</html>")),
    } as unknown as Fetcher;
    const res = await call("/internal/flag-decisions", {
      jwt: await accessJwt(OPERATOR),
      env: { ASSETS },
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("<html>panel</html>");
    expect(called).toBe(true);
  });

  it("keeps /healthz public and free of data", async () => {
    const res = await call("/healthz");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expectSecurityHeaders(res);
  });

  it("accepts only GET /healthz as public", async () => {
    expect((await call("/healthz", { method: "POST" })).status).toBe(401);
    expect((await call("/healthz/")).status).toBe(401);
    expect((await call("/healthz/x")).status).toBe(401);
    expect((await call("/api/healthz")).status).toBe(401);
  });

  it("fails closed and says so when the Access settings are missing", async () => {
    const jwt = await accessJwt(OPERATOR);
    for (const override of [
      { ACCESS_AUD: "" },
      { ACCESS_TEAM_DOMAIN: "" },
      { ACCESS_AUD: "   " },
      { ACCESS_TEAM_DOMAIN: "https://team.cloudflareaccess.com/REPLACE_ME" },
    ]) {
      const res = await call("/api/ops/session", { jwt, env: override });
      expect(res.status, JSON.stringify(override)).toBe(503);
      expect(await res.json()).toEqual({
        error: "access_not_configured",
        message: "Access is not configured",
      });
    }
  });
});
