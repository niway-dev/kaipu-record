import { afterEach, describe, expect, it, vi } from "vitest";
import { adminKit, API_SECRET, API_URL } from "./fake-api";
import { accessJwt, call, expectSecurityHeaders, OPERATOR, ORIGIN, STRANGER } from "./helpers";

type ProxyRoute = {
  method: "GET" | "POST";
  path: string;
  query?: string;
  body?: Record<string, unknown>;
};

const ALLOWED_ROUTES: ProxyRoute[] = [
  { method: "GET", path: "/api/admin-kit/features/config" },
  { method: "GET", path: "/api/admin-kit/features/list" },
  { method: "GET", path: "/api/admin-kit/features/stats" },
  {
    method: "GET",
    path: "/api/admin-kit/features/grants",
    query: "?key=synced-workspaces&limit=25&offset=0",
  },
  { method: "GET", path: "/api/admin-kit/features/people", query: "?q=ana" },
  {
    method: "POST",
    path: "/api/admin-kit/features/set-state",
    body: { key: "synced-workspaces", mode: "on", optInAllowed: false },
  },
  {
    method: "POST",
    path: "/api/admin-kit/features/grant",
    body: { key: "synced-workspaces", email: "ana@example.com" },
  },
  {
    method: "POST",
    path: "/api/admin-kit/features/revoke",
    body: { key: "synced-workspaces", userId: "kaipu-ana" },
  },
  { method: "GET", path: "/api/admin-kit/people/config" },
  { method: "GET", path: "/api/admin-kit/people/list", query: "?limit=25&search=ana" },
  { method: "GET", path: "/api/admin-kit/people/profile", query: "?userId=kaipu-ana" },
  { method: "GET", path: "/api/admin-kit/people/invitations", query: "?status=pending" },
  { method: "GET", path: "/api/admin-kit/people/sessions", query: "?userId=kaipu-ana" },
  {
    method: "POST",
    path: "/api/admin-kit/people/set-status",
    body: { userId: "kaipu-ana", status: "blocked", reason: "spam" },
  },
  {
    method: "POST",
    path: "/api/admin-kit/people/invitations/create",
    body: { emails: ["bea@example.com"] },
  },
  {
    method: "POST",
    path: "/api/admin-kit/people/invitations/revoke",
    body: { ids: ["invitation-1"] },
  },
  {
    method: "POST",
    path: "/api/admin-kit/people/sessions/revoke",
    body: { userId: "kaipu-ana", sessionId: "session-1" },
  },
  {
    method: "POST",
    path: "/api/admin-kit/people/sessions/revoke-all",
    body: { userId: "kaipu-ana" },
  },
  {
    method: "POST",
    path: "/api/admin-kit/people/tags/create",
    body: { name: "Beta" },
  },
  {
    method: "POST",
    path: "/api/admin-kit/people/tags/rename",
    body: { id: "tag-1", name: "Beta" },
  },
  {
    method: "POST",
    path: "/api/admin-kit/people/tags/delete",
    body: { id: "tag-1" },
  },
  {
    method: "POST",
    path: "/api/admin-kit/people/tags/assign",
    body: { tagIds: ["tag-1"], userIds: ["kaipu-ana"] },
  },
  {
    method: "POST",
    path: "/api/admin-kit/people/tags/unassign",
    body: { tagIds: ["tag-1"], userIds: ["kaipu-ana"] },
  },
  {
    method: "POST",
    path: "/api/admin-kit/people/segments/create",
    body: { name: "Testers", tagIds: ["tag-1"] },
  },
  {
    method: "POST",
    path: "/api/admin-kit/people/segments/update",
    body: { id: "segment-1", name: "Testers", tagIds: [] },
  },
  {
    method: "POST",
    path: "/api/admin-kit/people/segments/delete",
    body: { id: "segment-1" },
  },
  {
    method: "POST",
    path: "/api/admin-kit/people/notes/create",
    body: { userId: "kaipu-ana", body: "Hi" },
  },
  {
    method: "POST",
    path: "/api/admin-kit/people/notes/update",
    body: { userId: "kaipu-ana", id: "note-1", version: 1, body: "Hi" },
  },
  {
    method: "POST",
    path: "/api/admin-kit/people/notes/delete",
    body: { userId: "kaipu-ana", id: "note-1", version: 1 },
  },
  {
    method: "POST",
    path: "/api/admin-kit/people/export",
    body: { userId: "kaipu-ana" },
  },
  {
    method: "POST",
    path: "/api/admin-kit/people/export/download",
    body: { token: "download" },
  },
  {
    method: "POST",
    path: "/api/admin-kit/people/delete",
    body: { userId: "kaipu-ana", email: "ana@example.com" },
  },
  { method: "GET", path: "/api/admin-kit/people/tags" },
  { method: "GET", path: "/api/admin-kit/people/segments" },
  { method: "GET", path: "/api/admin-kit/people/segments/targets", query: "?tags=tag-1" },
  { method: "GET", path: "/api/admin-kit/people/notes", query: "?userId=kaipu-ana" },
  { method: "GET", path: "/api/admin-kit/people/account", query: "?userId=kaipu-ana" },
  { method: "GET", path: "/api/admin-kit/people/deletions" },
];

type CallOptions = Parameters<typeof call>[1];

function proxyCall(route: ProxyRoute, o: CallOptions = {}) {
  const { headers, ...rest } = o;
  return call(`${route.path}${route.query ?? ""}`, {
    method: route.method,
    ...(route.body === undefined ? {} : { body: route.body }),
    ...rest,
    headers: { accept: "application/json", origin: ORIGIN, ...headers },
  });
}

function captureLogs(): { text: () => string } {
  const calls: unknown[] = [];
  const record = (...args: unknown[]) => calls.push(...args);
  vi.spyOn(console, "log").mockImplementation(record);
  vi.spyOn(console, "info").mockImplementation(record);
  vi.spyOn(console, "warn").mockImplementation(record);
  vi.spyOn(console, "error").mockImplementation(record);
  return {
    text: () =>
      calls
        .map((value) =>
          typeof value === "string" ? value : value instanceof Error ? value.message : "value",
        )
        .join(" "),
  };
}

describe("/api/admin-kit/* proxy", () => {
  afterEach(() => vi.restoreAllMocks());

  for (const route of ALLOWED_ROUTES) {
    describe(`${route.method} ${route.path}`, () => {
      it("refuses a request with no Access JWT", async () => {
        const res = await proxyCall(route);
        expect(res.status).toBe(401);
        expect(await res.json()).toEqual({ error: "access_jwt_required" });
        expect(adminKit.asked).toEqual([]);
      });

      it("refuses a signed-in non-operator", async () => {
        const res = await proxyCall(route, { jwt: await accessJwt(STRANGER) });
        expect(res.status).toBe(403);
        expect(await res.json()).toEqual({ error: "forbidden", email: STRANGER });
        expect(adminKit.asked).toEqual([]);
      });

      it("forwards the operator's request to the API with the server secret", async () => {
        const res = await proxyCall(route, { jwt: await accessJwt(OPERATOR, { age: 0 }) });
        expect(res.status).toBe(200);
        expect(res.headers.get("cache-control")).toBe("no-store");
        expectSecurityHeaders(res);

        expect(adminKit.asked).toHaveLength(1);
        const asked = adminKit.asked[0]!;
        expect(asked.method).toBe(route.method);
        expect(asked.path).toBe(route.path);
        expect(asked.query).toBe(route.query ?? "");
        expect(asked.headers.get("authorization")).toBe(`Bearer ${API_SECRET}`);
        expect(asked.headers.get("accept")).toBe("application/json");
        if (route.body) {
          expect(asked.headers.get("content-type")).toBe("application/json");
          expect(JSON.parse(asked.body)).toEqual(route.body);
        } else {
          expect(asked.body).toBe("");
        }
      });
    });
  }

  it("rejects every path outside the admin allowlist with 404", async () => {
    const jwt = await accessJwt(OPERATOR);
    for (const path of [
      "/api/admin-kit/waitlist/config",
      "/api/admin-kit/early-access/config",
      "/api/admin-kit/people/run-action",
      "/api/admin-kit/people/invite-codes",
      "/api/admin-kit/people/unknown",
      "/api/admin-kit/people",
      "/api/admin-kit/banners/config",
      "/api/admin-kit/feedback/config",
      "/api/admin-kit/meta",
      "/api/admin-kit/features/me",
      "/api/admin-kit/features/labs",
      "/api/admin-kit/features/opt-in",
      "/api/admin-kit/features/unknown",
      "/api/admin-kit/features/config/extra",
      "/api/admin-kit/features",
    ]) {
      const res = await call(path, { jwt, headers: { accept: "application/json" } });
      expect(res.status, path).toBe(404);
      expect(await res.json(), path).toEqual({ error: "not_found" });
    }
    expect(adminKit.asked).toEqual([]);
  });

  it("rejects methods outside the route's allowlist with 405", async () => {
    const jwt = await accessJwt(OPERATOR);
    const cases: [string, string, string][] = [
      ["POST", "/api/admin-kit/features/list", "GET"],
      ["DELETE", "/api/admin-kit/features/config", "GET"],
      ["GET", "/api/admin-kit/features/set-state", "POST"],
      ["PUT", "/api/admin-kit/features/grant", "POST"],
    ];
    for (const [method, path, allow] of cases) {
      const res = await call(path, {
        method,
        jwt,
        headers: { origin: ORIGIN, "content-type": "application/json" },
        body: method === "GET" || method === "DELETE" ? undefined : "{}",
      });
      expect(res.status, `${method} ${path}`).toBe(405);
      expect(res.headers.get("allow"), `${method} ${path}`).toBe(allow);
      expect(await res.json(), `${method} ${path}`).toEqual({ error: "method_not_allowed" });
    }
    expect(adminKit.asked).toEqual([]);
  });

  it("requires a same-origin request for writes", async () => {
    const jwt = await accessJwt(OPERATOR);
    const body = { key: "synced-workspaces", mode: "on", optInAllowed: false };
    for (const headers of [{}, { origin: "https://evil.example" }, { origin: "null" }] as Record<
      string,
      string
    >[]) {
      const res = await call("/api/admin-kit/features/set-state", {
        method: "POST",
        jwt,
        body,
        headers,
      });
      expect(res.status, JSON.stringify(headers)).toBe(403);
      expect(await res.json(), JSON.stringify(headers)).toEqual({ error: "bad_origin" });
    }
    expect(adminKit.asked).toEqual([]);

    const configured = await call("/api/admin-kit/features/set-state", {
      method: "POST",
      jwt,
      body,
      headers: { origin: "http://localhost:3002" },
      env: { OPS_ORIGIN: "http://localhost:3002" },
    });
    expect(configured.status).toBe(200);
    expect(adminKit.asked).toHaveLength(1);
  });

  it("strips cookies, incoming auth and Access headers and forwards only content-type and accept", async () => {
    const jwt = await accessJwt(OPERATOR);
    const res = await call("/api/admin-kit/features/grants?key=synced-workspaces&limit=10", {
      jwt,
      cookie: "session=secret-cookie",
      headers: {
        authorization: "Bearer client-token",
        accept: "application/json",
        "content-type": "application/json",
        "cf-access-jwt-assertion": jwt,
        "cf-access-authenticated-user-email": "spoofed@example.com",
        "x-forwarded-for": "203.0.113.9",
        "x-custom": "drop-me",
      },
    });
    expect(res.status).toBe(200);
    expect(adminKit.asked).toHaveLength(1);
    const received = adminKit.asked[0]!.headers;
    expect(received.get("authorization")).toBe(`Bearer ${API_SECRET}`);
    expect(received.get("accept")).toBe("application/json");
    expect(received.get("content-type")).toBe("application/json");
    for (const name of [
      "cookie",
      "x-forwarded-for",
      "x-custom",
      "cf-access-jwt-assertion",
      "cf-access-authenticated-user-email",
    ]) {
      expect(received.get(name), name).toBeNull();
    }
  });

  it("forwards a POST body and query string untouched", async () => {
    const jwt = await accessJwt(OPERATOR);
    const body = { key: "synced-workspaces", mode: "targeted", optInAllowed: true };
    const res = await call("/api/admin-kit/features/set-state?ignored=1", {
      method: "POST",
      jwt,
      body,
      cookie: "session=secret",
      headers: {
        origin: ORIGIN,
        authorization: "Bearer client-token",
        accept: "application/json",
        "cf-access-jwt-assertion": jwt,
      },
    });
    expect(res.status).toBe(200);
    const asked = adminKit.asked[0]!;
    expect(asked.method).toBe("POST");
    expect(asked.query).toBe("?ignored=1");
    expect(JSON.parse(asked.body)).toEqual(body);
    expect(asked.headers.get("authorization")).toBe(`Bearer ${API_SECRET}`);
    expect(asked.headers.get("cookie")).toBeNull();
    expect(asked.headers.get("cf-access-jwt-assertion")).toBeNull();
    expect(asked.headers.get("content-type")).toBe("application/json");
    expect(asked.init.redirect).toBe("manual");
  });

  it("passes through non-auth upstream answers and strips Set-Cookie", async () => {
    const jwt = await accessJwt(OPERATOR);
    adminKit.answer = async () =>
      Response.json(
        { features: [], extra: "kept" },
        {
          status: 201,
          headers: {
            "set-cookie": "session=upstream-secret; Path=/; HttpOnly",
            "x-upstream": "yes",
          },
        },
      );
    const res = await call("/api/admin-kit/features/list", { jwt });
    expect(res.status).toBe(201);
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(res.headers.getSetCookie()).toEqual([]);
    expect(res.headers.get("x-upstream")).toBe("yes");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ features: [], extra: "kept" });
  });

  it("passes through non-auth client errors such as 400", async () => {
    const jwt = await accessJwt(OPERATOR);
    adminKit.answer = async () =>
      Response.json(
        { code: "BAD_REQUEST", message: "Invalid body" },
        { status: 400, headers: { "set-cookie": "a=b" } },
      );
    const res = await call("/api/admin-kit/features/set-state", {
      method: "POST",
      jwt,
      body: { key: "synced-workspaces", mode: "on", optInAllowed: false },
      headers: { origin: ORIGIN },
    });
    expect(res.status).toBe(400);
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(await res.json()).toEqual({ code: "BAD_REQUEST", message: "Invalid body" });
  });

  it("maps upstream 401, 403 and redirects to 502 api_failed", async () => {
    const jwt = await accessJwt(OPERATOR);
    const failures: [string, () => Promise<Response>][] = [
      [
        "401",
        async () =>
          Response.json(
            { code: "UNAUTHORIZED" },
            { status: 401, headers: { "set-cookie": "a=b" } },
          ),
      ],
      ["403", async () => Response.json({ code: "FORBIDDEN" }, { status: 403 })],
      [
        "302",
        async () => new Response(null, { status: 302, headers: { location: "https://evil.test" } }),
      ],
    ];
    for (const [name, answer] of failures) {
      adminKit.answer = answer;
      const res = await call("/api/admin-kit/features/config", { jwt });
      expect(res.status, name).toBe(502);
      expect(await res.json(), name).toEqual({ error: "api_failed" });
      expect(res.headers.get("set-cookie"), name).toBeNull();
      expect(res.headers.get("location"), name).toBeNull();
    }
  });

  it("passes on a refusal the operator can act on", async () => {
    const jwt = await accessJwt(OPERATOR);
    const refusal = { code: "DOWNLOAD_EXPIRED", message: "This download has expired." };
    adminKit.answer = async () => Response.json(refusal, { status: 403 });
    const res = await call("/api/admin-kit/people/export/download", {
      method: "POST",
      body: { token: "old" },
      jwt,
      headers: { origin: ORIGIN },
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual(refusal);
  });

  it("deletes an account only within 10 minutes of the operator's sign-in", async () => {
    const remove = async (age: number) =>
      call("/api/admin-kit/people/delete", {
        method: "POST",
        body: { userId: "kaipu-ana", email: "ana@example.com" },
        jwt: await accessJwt(OPERATOR, { age }),
        headers: { origin: ORIGIN },
      });

    const late = await remove(11 * 60);
    expect(late.status).toBe(403);
    expect(await late.json()).toMatchObject({ code: "CONFIRMATION_REQUIRED" });
    expect(adminKit.asked).toEqual([]);

    expect((await remove(9 * 60)).status).toBe(200);
    expect(adminKit.asked).toHaveLength(1);
  });

  it("maps a network error to 502 api_failed", async () => {
    const jwt = await accessJwt(OPERATOR);
    adminKit.answer = async () => Promise.reject(new TypeError("network down"));
    const logs = captureLogs();
    const res = await call("/api/admin-kit/features/config", { jwt });
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "api_failed" });
    expect(logs.text()).not.toContain(API_SECRET);
    expect(logs.text()).not.toContain(API_URL);
  });

  it("aborts an upstream call after 5 seconds", async () => {
    const jwt = await accessJwt(OPERATOR);
    let aborted = false;
    let markReached: () => void = () => {};
    const reached = new Promise<void>((resolve) => {
      markReached = resolve;
    });
    adminKit.answer = (_url, init) => {
      markReached();
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => {
          aborted = true;
          reject(new DOMException("Aborted", "AbortError"));
        });
      });
    };
    vi.useFakeTimers();
    try {
      const pending = call("/api/admin-kit/features/list", { jwt });
      await reached;
      await vi.advanceTimersByTimeAsync(4_999);
      expect(aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const res = await pending;
      expect(aborted).toBe(true);
      expect(res.status).toBe(502);
      expect(await res.json()).toEqual({ error: "api_failed" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("answers api_not_linked without calling the API when the link is off", async () => {
    const jwt = await accessJwt(OPERATOR);
    const overrides = [
      { OPS_API_SECRET: undefined },
      { OPS_API_SECRET: "" },
      { OPS_API_SECRET: "short" },
      { KAIPU_API_URL: "" },
      { KAIPU_API_URL: "http://api.test" },
      { KAIPU_API_URL: "https://api.test/path" },
      { KAIPU_API_URL: "https://api.test?x=1" },
    ];
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const env of overrides) {
      const res = await call("/api/admin-kit/features/config", { jwt, env });
      expect(res.status, JSON.stringify(env)).toBe(503);
      expect(await res.json(), JSON.stringify(env)).toEqual({ error: "api_not_linked" });
    }
    expect(adminKit.asked).toEqual([]);
  });
});
