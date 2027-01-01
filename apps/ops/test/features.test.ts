import { beforeEach, describe, expect, it } from "vitest";
import {
  accessJwt,
  call,
  cookiesOf,
  OPERATOR,
  ORIGIN,
  resetDb,
  SECOND_OPERATOR,
  STRANGER,
  testEnv,
} from "./helpers";

type AdminRoute = {
  method: "GET" | "POST";
  path: string;
  body?: (userId: string) => unknown;
};

const ADMIN_ROUTES: AdminRoute[] = [
  { method: "GET", path: "/api/auth/features/config" },
  { method: "GET", path: "/api/auth/features/list" },
  { method: "GET", path: "/api/auth/features/stats" },
  { method: "GET", path: "/api/auth/features/grants?key=synced-workspaces" },
  { method: "GET", path: "/api/auth/features/people?q=ana" },
  {
    method: "POST",
    path: "/api/auth/features/set-state",
    body: () => ({ key: "synced-workspaces", mode: "on", optInAllowed: false }),
  },
  {
    method: "POST",
    path: "/api/auth/features/grant",
    body: () => ({ key: "synced-workspaces", email: "ana@example.com" }),
  },
  {
    method: "POST",
    path: "/api/auth/features/revoke",
    body: (userId) => ({ key: "synced-workspaces", userId }),
  },
];

type CallOptions = Parameters<typeof call>[1];
type EnvOverride = NonNullable<CallOptions>["env"];

async function operatorLogin(env?: EnvOverride) {
  const jwt = await accessJwt(OPERATOR);
  const res = await call("/api/auth/cf-access/session", {
    method: "POST",
    jwt,
    headers: { origin: ORIGIN },
    ...(env ? { env } : {}),
  });
  expect(res.status).toBe(200);
  const cookie = cookiesOf(res);
  const row = await testEnv.DB.prepare('select id from "user" where email = ?')
    .bind(OPERATOR)
    .first<{ id: string }>();
  return { jwt, cookie, userId: row!.id };
}

function adminCall(route: AdminRoute, userId: string, o: CallOptions = {}) {
  return call(route.path, {
    ...o,
    method: route.method,
    ...(route.body ? { body: route.body(userId) } : {}),
  });
}

describe("features admin routes", () => {
  beforeEach(resetDb);

  for (const route of ADMIN_ROUTES) {
    describe(`${route.method} ${route.path}`, () => {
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
      ];

      it.each(bad)("refuses a session with %s", async (_name, make) => {
        const { cookie, userId } = await operatorLogin();
        const res = await adminCall(route, userId, {
          cookie,
          jwt: await make(),
          headers: { origin: ORIGIN },
        });
        expect(res.status).toBe(401);
        expect(res.headers.get("cache-control")).toBe("no-store");
      });

      it("refuses with no session cookie even with an operator JWT", async () => {
        const jwt = await accessJwt(OPERATOR);
        const res = await adminCall(route, "user-1", { jwt, headers: { origin: ORIGIN } });
        expect(res.status).toBe(401);
      });

      it("refuses a valid JWT of a non-operator for the session user", async () => {
        const { cookie, userId } = await operatorLogin();
        const res = await adminCall(route, userId, {
          cookie,
          jwt: await accessJwt(STRANGER),
          headers: { origin: ORIGIN },
        });
        expect(res.status).toBe(403);
      });

      it("refuses a valid JWT of another operator when the session belongs to someone else", async () => {
        const { cookie, userId } = await operatorLogin();
        const res = await adminCall(route, userId, {
          cookie,
          jwt: await accessJwt(SECOND_OPERATOR),
          env: { OPERATOR_EMAILS: `${OPERATOR},${SECOND_OPERATOR}` },
          headers: { origin: ORIGIN },
        });
        expect(res.status).toBe(403);
      });

      it("refuses when the Access config is empty", async () => {
        const { cookie, userId } = await operatorLogin();
        for (const override of [{ ACCESS_AUD: "" }, { ACCESS_TEAM_DOMAIN: "" }]) {
          const res = await adminCall(route, userId, {
            cookie,
            jwt: await accessJwt(OPERATOR),
            env: override,
            headers: { origin: ORIGIN },
          });
          expect(res.status, JSON.stringify(override)).toBe(503);
        }
      });

      it("allows the operator with a session and their own Access JWT", async () => {
        const { cookie, jwt, userId } = await operatorLogin();
        const res = await adminCall(route, userId, { cookie, jwt, headers: { origin: ORIGIN } });
        expect(res.status).toBe(200);
        expect(res.headers.get("cache-control")).toBe("no-store");
      });
    });
  }

  it("refuses an operator removed from OPERATOR_EMAILS after signing in with a valid JWT", async () => {
    const { cookie, jwt } = await operatorLogin();
    const res = await call("/api/auth/features/config", {
      jwt,
      cookie,
      env: { OPERATOR_EMAILS: "someone-else@example.com" },
      headers: { origin: ORIGIN },
    });
    expect(res.status).toBe(403);
  });

  it("declares the four flags, all off by default", async () => {
    const { cookie, jwt } = await operatorLogin();
    const config = await call("/api/auth/features/config", {
      jwt,
      cookie,
      headers: { origin: ORIGIN },
    });
    expect(config.status).toBe(200);
    expect(await config.json()).toMatchObject({
      features: [
        { key: "synced-workspaces", default: false, labs: false },
        { key: "workspace-directory", default: false, labs: false },
        { key: "cloud-uploads", default: false, labs: false },
        { key: "library-sweep", default: false, labs: false },
      ],
    });

    const list = await call("/api/auth/features/list", {
      jwt,
      cookie,
      headers: { origin: ORIGIN },
    });
    expect(list.status).toBe(200);
    const body = (await list.json()) as {
      features: { key: string; mode: string; default: boolean }[];
    };
    expect(body.features.map((f) => [f.key, f.mode, f.default])).toEqual([
      ["synced-workspaces", "targeted", false],
      ["workspace-directory", "targeted", false],
      ["cloud-uploads", "targeted", false],
      ["library-sweep", "targeted", false],
    ]);
  });

  it("lets the operator flip a flag and evaluates features/me from the same D1", async () => {
    const { cookie, jwt } = await operatorLogin();
    const before = await call("/api/auth/features/me", {
      jwt,
      cookie,
      headers: { origin: ORIGIN },
    });
    expect(before.status).toBe(200);
    expect(await before.json()).toMatchObject({
      flags: {
        "synced-workspaces": false,
        "workspace-directory": false,
        "cloud-uploads": false,
        "library-sweep": false,
      },
    });

    const set = await call("/api/auth/features/set-state", {
      method: "POST",
      jwt,
      cookie,
      headers: { origin: ORIGIN },
      body: { key: "synced-workspaces", mode: "on", optInAllowed: false },
    });
    expect(set.status).toBe(200);
    const after = await call("/api/auth/features/me", { jwt, cookie, headers: { origin: ORIGIN } });
    expect(await after.json()).toMatchObject({
      flags: {
        "synced-workspaces": true,
        "workspace-directory": false,
        "cloud-uploads": false,
        "library-sweep": false,
      },
    });
  });
});
