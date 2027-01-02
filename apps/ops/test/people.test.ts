import { afterEach, describe, expect, it, vi } from "vitest";
import { api, API_SECRET } from "./fake-api";
import { accessJwt, call, OPERATOR, ORIGIN, STRANGER } from "./helpers";

type Route = {
  method: "GET" | "POST";
  path: string;
  apiRoute: string;
  body?: unknown;
  extras: Record<string, unknown>;
  declared: Record<string, unknown>;
};

const ROUTES: Route[] = [
  {
    method: "GET",
    path: "/api/ops/invites",
    apiRoute: "invites.list",
    extras: {
      mode: "allowlist",
      signUpUrl: "https://app.test/auth/signup",
      invites: [{ email: "ana@example.com", invitedAt: Date.UTC(2026, 0, 2), note: "drop" }],
      secret: API_SECRET,
      extra: "drop",
    },
    declared: {
      mode: "allowlist",
      signUpUrl: "https://app.test/auth/signup",
      invites: [{ email: "ana@example.com", invitedAt: Date.UTC(2026, 0, 2) }],
    },
  },
  {
    method: "POST",
    path: "/api/ops/invites",
    apiRoute: "invites.add",
    body: { emails: ["ana@example.com"] },
    extras: {
      results: [{ email: "ana@example.com", result: "invited", note: "drop" }],
      secret: API_SECRET,
      extra: "drop",
    },
    declared: { results: [{ email: "ana@example.com", result: "invited" }] },
  },
  {
    method: "POST",
    path: "/api/ops/invites/cancel",
    apiRoute: "invites.cancel",
    body: { email: "ana@example.com" },
    extras: { cancelled: true, secret: API_SECRET, extra: "drop" },
    declared: { cancelled: true },
  },
  {
    method: "GET",
    path: "/api/ops/people",
    apiRoute: "people.list",
    extras: {
      people: [
        {
          id: "kaipu-ana",
          email: "ana@example.com",
          name: "Ana",
          createdAt: Date.UTC(2026, 0, 2),
          blocked: false,
          subscription: {
            plan: "pro",
            status: "active",
            provider: "stripe",
            currentPeriodEnd: Date.UTC(2027, 2, 30),
            inForce: true,
            updatedAt: Date.UTC(2026, 0, 2),
            note: "drop",
          },
          storage: { usedBytes: 180_000_000, capacityBytes: 250_000_000, note: "drop" },
          note: "drop",
        },
      ],
      nextCursor: "next",
      secret: API_SECRET,
      extra: "drop",
    },
    declared: {
      people: [
        {
          id: "kaipu-ana",
          email: "ana@example.com",
          name: "Ana",
          createdAt: Date.UTC(2026, 0, 2),
          blocked: false,
          subscription: {
            plan: "pro",
            status: "active",
            provider: "stripe",
            currentPeriodEnd: Date.UTC(2027, 2, 30),
            inForce: true,
            updatedAt: Date.UTC(2026, 0, 2),
          },
          storage: { usedBytes: 180_000_000, capacityBytes: 250_000_000 },
        },
      ],
      nextCursor: "next",
    },
  },
  {
    method: "POST",
    path: "/api/ops/people/block",
    apiRoute: "people.block",
    body: { id: "kaipu-ana" },
    extras: { found: true, secret: API_SECRET, extra: "drop" },
    declared: { found: true },
  },
  {
    method: "POST",
    path: "/api/ops/people/unblock",
    apiRoute: "people.unblock",
    body: { id: "kaipu-ana" },
    extras: { found: true, secret: API_SECRET, extra: "drop" },
    declared: { found: true },
  },
  {
    method: "POST",
    path: "/api/ops/people/plan",
    apiRoute: "people.grantPlan",
    body: {
      id: "kaipu-ana",
      months: 3,
      note: "beta tester",
      expectedUpdatedAt: Date.UTC(2026, 0, 2),
    },
    extras: { result: "granted", secret: API_SECRET, extra: "drop" },
    declared: { result: "granted" },
  },
  {
    method: "POST",
    path: "/api/ops/people/plan/remove",
    apiRoute: "people.revokePlan",
    body: { id: "kaipu-ana", expectedUpdatedAt: Date.UTC(2026, 0, 2) },
    extras: { result: "revoked", secret: API_SECRET, extra: "drop" },
    declared: { result: "revoked" },
  },
  {
    method: "GET",
    path: "/api/ops/people/plan-history?id=kaipu-ana",
    apiRoute: "people.planHistory",
    extras: {
      person: {
        id: "kaipu-ana",
        email: "ana@example.com",
        name: "Ana",
        createdAt: Date.UTC(2026, 0, 2),
        blocked: false,
        subscription: null,
        storage: { usedBytes: 0, capacityBytes: 250_000_000 },
        note: "drop",
      },
      events: [
        {
          id: "event-1",
          kind: "granted",
          source: "paddle",
          plan: "pro",
          months: 3,
          periodStart: Date.UTC(2026, 0, 1),
          periodEnd: Date.UTC(2026, 3, 1),
          note: "beta tester",
          createdAt: Date.UTC(2026, 0, 1),
          extra: "drop",
        },
      ],
      secret: API_SECRET,
      extra: "drop",
    },
    declared: {
      person: {
        id: "kaipu-ana",
        email: "ana@example.com",
        name: "Ana",
        createdAt: Date.UTC(2026, 0, 2),
        blocked: false,
        subscription: null,
        storage: { usedBytes: 0, capacityBytes: 250_000_000 },
      },
      events: [
        {
          id: "event-1",
          kind: "granted",
          source: "paddle",
          plan: "pro",
          months: 3,
          periodStart: Date.UTC(2026, 0, 1),
          periodEnd: Date.UTC(2026, 3, 1),
          note: "beta tester",
          createdAt: Date.UTC(2026, 0, 1),
        },
      ],
    },
  },
];

type CallOptions = Parameters<typeof call>[1];

function fire(route: Route, options: CallOptions = {}) {
  return call(route.path, {
    method: route.method,
    ...(route.body !== undefined ? { body: route.body } : {}),
    ...options,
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

const expectNoSecrets = (text: string) => {
  expect(text).not.toContain("@");
  expect(text).not.toContain(API_SECRET);
  expect(text).not.toContain("Ana");
};

describe("ops people API routes", () => {
  afterEach(() => vi.restoreAllMocks());

  for (const route of ROUTES) {
    describe(`${route.method} ${route.path}`, () => {
      it("refuses a request with no Access JWT", async () => {
        const res = await fire(route, { headers: { origin: ORIGIN } });
        expect(res.status).toBe(401);
        expect(await res.json()).toEqual({ error: "access_jwt_required" });
      });

      it("refuses a valid JWT of a non-operator", async () => {
        const res = await fire(route, {
          jwt: await accessJwt(STRANGER),
          headers: { origin: ORIGIN },
        });
        expect(res.status).toBe(403);
        expect(await res.json()).toEqual({ error: "forbidden", email: STRANGER });
      });

      it("refuses an operator removed from OPERATOR_EMAILS", async () => {
        const res = await fire(route, {
          jwt: await accessJwt(OPERATOR),
          env: { OPERATOR_EMAILS: "someone-else@example.com" },
          headers: { origin: ORIGIN },
        });
        expect(res.status).toBe(403);
        expect(await res.json()).toEqual({ error: "forbidden", email: OPERATOR });
      });

      if (route.method === "POST") {
        it("refuses a write without an Origin we serve", async () => {
          const jwt = await accessJwt(OPERATOR);
          const rejected: Record<string, string>[] = [{}, { origin: "https://evil.example" }];
          for (const headers of rejected) {
            const res = await fire(route, { jwt, headers });
            expect(res.status, JSON.stringify(headers)).toBe(403);
            expect(await res.json()).toEqual({ error: "bad_origin" });
          }
        });
      }

      it("answers api_not_linked when the API link is off", async () => {
        const jwt = await accessJwt(OPERATOR);
        for (const env of [{ OPS_API_SECRET: undefined }, { KAIPU_API_URL: "" }]) {
          const res = await fire(route, {
            jwt,
            env,
            headers: { origin: ORIGIN },
          });
          expect(res.status, JSON.stringify(env)).toBe(503);
          expect(await res.json()).toEqual({ error: "api_not_linked" });
        }
        expect(api.asked).toEqual([]);
      });

      it("answers 502 when the API is down, fails or answers something else", async () => {
        const jwt = await accessJwt(OPERATOR);
        const failures: [string, () => Promise<Response>][] = [
          ["down", () => Promise.reject(new TypeError("network down"))],
          ["failing", async () => Response.json({ error: { message: "nope" } }, { status: 500 })],
          ["a login page", async () => new Response("<html>")],
          [
            "another shape",
            async () => Response.json({ email: "ana@example.com", secret: API_SECRET }),
          ],
        ];
        const logs = captureLogs();
        for (const [name, answer] of failures) {
          api.asked = [];
          api.answer = answer;
          const res = await fire(route, { jwt, headers: { origin: ORIGIN } });
          expect(res.status, name).toBe(502);
          const body = (await res.json()) as Record<string, unknown>;
          expect(Object.keys(body).sort(), name).toEqual(["error", "route", "status"]);
          expect(body.error, name).toBe("api_failed");
          expect(body.route, name).toBe(route.apiRoute);
          const text = JSON.stringify(body);
          expectNoSecrets(text);
          expectNoSecrets(logs.text());
        }
      });

      it("passes only the declared fields from a successful answer", async () => {
        const jwt = await accessJwt(OPERATOR);
        const logs = captureLogs();
        api.answer = async () => Response.json(route.extras);
        const res = await fire(route, { jwt, headers: { origin: ORIGIN } });
        expect(res.status).toBe(200);
        expect(res.headers.get("cache-control")).toBe("no-store");
        expect(await res.json()).toEqual(route.declared);
        expect(logs.text()).toBe("");
        expect(api.asked.map((entry) => entry.route)).toEqual([route.apiRoute]);
      });
    });
  }

  it("passes the people search and cursor to the API, and nothing else", async () => {
    const jwt = await accessJwt(OPERATOR);
    const res = await call("/api/ops/people?query=ana&cursor=next", {
      jwt,
      headers: { origin: ORIGIN },
    });
    expect(res.status).toBe(200);
    expect(api.asked[0]?.body).toEqual({ query: "ana", cursor: "next" });
  });

  it("answers 400, not 502, when the API rejects the request as invalid", async () => {
    const jwt = await accessJwt(OPERATOR);
    const logs = captureLogs();
    api.answer = async () =>
      Response.json({ error: { message: "Invalid request" } }, { status: 400 });
    const res = await fire(ROUTES[1]!, { jwt, headers: { origin: ORIGIN } });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_request" });
    expectNoSecrets(logs.text());
  });

  it("accepts only the declared write bodies", async () => {
    const jwt = await accessJwt(OPERATOR);
    for (const [route, body] of [
      [ROUTES[1]!, { emails: [] }],
      [ROUTES[1]!, { emails: Array.from({ length: 51 }, (_, i) => `a${i}@example.com`) }],
      [ROUTES[1]!, { emails: ["ana@example..com"] }],
      [ROUTES[1]!, { emails: ["ana@example.c"] }],
      [ROUTES[1]!, { emails: ["not-an-email"] }],
      [ROUTES[2]!, { email: "" }],
      [ROUTES[2]!, { email: "ana@example..com" }],
      [ROUTES[4]!, { id: "" }],
      [ROUTES[5]!, {}],
    ] as [Route, unknown][]) {
      const res = await fire(route, {
        jwt,
        body,
        headers: { origin: ORIGIN },
      });
      expect(res.status, `${route.path} ${JSON.stringify(body)}`).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_request" });
    }
    expect(api.asked).toEqual([]);
  });

  it("accepts only the declared plan bodies and query", async () => {
    const jwt = await accessJwt(OPERATOR);
    const bodies: [Route, unknown][] = [
      [ROUTES[6]!, {}],
      [ROUTES[6]!, { id: "", months: null, expectedUpdatedAt: null }],
      [ROUTES[6]!, { id: "x".repeat(129), months: null, expectedUpdatedAt: null }],
      [ROUTES[6]!, { id: "kaipu-ana", expectedUpdatedAt: null }],
      [ROUTES[6]!, { id: "kaipu-ana", months: 0, expectedUpdatedAt: null }],
      [ROUTES[6]!, { id: "kaipu-ana", months: 37, expectedUpdatedAt: null }],
      [ROUTES[6]!, { id: "kaipu-ana", months: 1.5, expectedUpdatedAt: null }],
      [ROUTES[6]!, { id: "kaipu-ana", months: "3", expectedUpdatedAt: null }],
      [ROUTES[6]!, { id: "kaipu-ana", months: null }],
      [ROUTES[6]!, { id: "kaipu-ana", months: null, expectedUpdatedAt: "now" }],
      [
        ROUTES[6]!,
        { id: "kaipu-ana", months: null, expectedUpdatedAt: null, note: "x".repeat(201) },
      ],
      [ROUTES[6]!, { id: "kaipu-ana", months: null, expectedUpdatedAt: null, note: 42 }],
      [ROUTES[6]!, { id: "kaipu-ana", months: null, expectedUpdatedAt: null, note: null }],
      [ROUTES[7]!, {}],
      [ROUTES[7]!, { id: "", expectedUpdatedAt: 0 }],
      [ROUTES[7]!, { id: "x".repeat(129), expectedUpdatedAt: 0 }],
      [ROUTES[7]!, { id: "kaipu-ana" }],
      [ROUTES[7]!, { id: "kaipu-ana", expectedUpdatedAt: null }],
      [ROUTES[7]!, { id: "kaipu-ana", expectedUpdatedAt: "0" }],
    ];
    for (const [route, body] of bodies) {
      const res = await fire(route, { jwt, body, headers: { origin: ORIGIN } });
      expect(res.status, `${route.path} ${JSON.stringify(body)}`).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_request" });
    }
    for (const path of [
      "/api/ops/people/plan-history",
      "/api/ops/people/plan-history?id=",
      "/api/ops/people/plan-history?id=%20%20",
      `/api/ops/people/plan-history?id=${"x".repeat(129)}`,
    ]) {
      const res = await call(path, { jwt, headers: { origin: ORIGIN } });
      expect(res.status, path).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_request" });
    }
    expect(api.asked).toEqual([]);
  });

  it("forwards only the declared plan fields and trims the note", async () => {
    const jwt = await accessJwt(OPERATOR);
    api.answer = async () => Response.json({ result: "granted" });
    const res = await fire(ROUTES[6]!, {
      jwt,
      body: {
        id: "kaipu-ana",
        months: 6,
        note: "  beta tester  ",
        expectedUpdatedAt: 123,
        extra: "drop",
      },
      headers: { origin: ORIGIN },
    });
    expect(res.status).toBe(200);
    expect(api.asked[0]?.body).toEqual({
      id: "kaipu-ana",
      months: 6,
      note: "beta tester",
      expectedUpdatedAt: 123,
    });

    api.asked = [];
    const blankNote = await fire(ROUTES[6]!, {
      jwt,
      body: { id: "kaipu-ana", months: null, note: "   ", expectedUpdatedAt: null },
      headers: { origin: ORIGIN },
    });
    expect(blankNote.status).toBe(200);
    expect(api.asked[0]?.body).toEqual({
      id: "kaipu-ana",
      months: null,
      expectedUpdatedAt: null,
    });

    api.asked = [];
    api.answer = async () => Response.json({ result: "revoked" });
    const removed = await fire(ROUTES[7]!, {
      jwt,
      body: { id: "kaipu-ana", expectedUpdatedAt: 456, extra: "drop" },
      headers: { origin: ORIGIN },
    });
    expect(removed.status).toBe(200);
    expect(api.asked[0]?.body).toEqual({ id: "kaipu-ana", expectedUpdatedAt: 456 });
  });

  it("passes every plan result through", async () => {
    const jwt = await accessJwt(OPERATOR);
    for (const result of [
      "granted",
      "renewed",
      "open_ended",
      "changed",
      "provider_owned",
      "not_found",
    ]) {
      api.answer = async () => Response.json({ result });
      const res = await fire(ROUTES[6]!, { jwt, headers: { origin: ORIGIN } });
      expect(res.status, result).toBe(200);
      expect(await res.json()).toEqual({ result });
    }
    for (const result of ["revoked", "changed", "provider_owned", "not_found"]) {
      api.answer = async () => Response.json({ result });
      const res = await fire(ROUTES[7]!, { jwt, headers: { origin: ORIGIN } });
      expect(res.status, result).toBe(200);
      expect(await res.json()).toEqual({ result });
    }
  });

  it("refuses unknown plan results, event kinds and bad sources", async () => {
    const jwt = await accessJwt(OPERATOR);
    const logs = captureLogs();

    api.answer = async () => Response.json({ result: "weird" });
    const unknownGrant = await fire(ROUTES[6]!, {
      jwt,
      headers: { origin: ORIGIN },
    });
    expect(unknownGrant.status).toBe(502);
    expect(await unknownGrant.json()).toMatchObject({
      error: "api_failed",
      route: "people.grantPlan",
    });

    api.answer = async () => Response.json({ result: "weird" });
    const unknownRevoke = await fire(ROUTES[7]!, {
      jwt,
      headers: { origin: ORIGIN },
    });
    expect(unknownRevoke.status).toBe(502);
    expect(await unknownRevoke.json()).toMatchObject({
      error: "api_failed",
      route: "people.revokePlan",
    });

    const event = {
      id: "event-1",
      kind: "granted",
      source: "ops",
      plan: "pro",
      months: 3,
      periodStart: 1,
      periodEnd: 2,
      note: null,
      createdAt: 1,
    };
    for (const broken of [
      { ...event, kind: "bogus" },
      { ...event, source: "" },
      { ...event, source: "x".repeat(65) },
    ]) {
      api.answer = async () => Response.json({ person: null, events: [broken] });
      const res = await fire(ROUTES[8]!, { jwt, headers: { origin: ORIGIN } });
      expect(res.status, JSON.stringify(broken)).toBe(502);
      expect(await res.json()).toMatchObject({
        error: "api_failed",
        route: "people.planHistory",
      });
    }
    expectNoSecrets(logs.text());
  });

  it("refuses a people.list answer without the new fields", async () => {
    const jwt = await accessJwt(OPERATOR);
    const person = {
      id: "kaipu-ana",
      email: "ana@example.com",
      name: "Ana",
      createdAt: Date.UTC(2026, 0, 2),
      blocked: false,
    };
    for (const broken of [
      person,
      { ...person, subscription: null },
      { ...person, storage: { usedBytes: 0, capacityBytes: null } },
      { ...person, storage: { usedBytes: 0 } },
    ]) {
      api.answer = async () => Response.json({ people: [broken], nextCursor: null });
      const res = await call("/api/ops/people", { jwt, headers: { origin: ORIGIN } });
      expect(res.status, JSON.stringify(broken)).toBe(502);
      expect(await res.json()).toMatchObject({
        error: "api_failed",
        route: "people.list",
      });
    }
  });
});
