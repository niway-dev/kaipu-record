// Two proofs on every admin route; see features/ops-panel.md.
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { customSession } from "better-auth/plugins";
import { features } from "niway-admin-kit/features";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AUD, OWNER_EMAIL, TEAM_DOMAIN, accessJwks, mintToken } from "./access-test-support";
import { featureRegistry } from "./feature-registry";
import { operatorAccess, parseOperatorConfig, type OperatorEnv } from "./operator";

// `@kaipu/infra-db/client` opens a Neon client at import time and throws on an empty URL. Neon
// only parses it; nothing here reaches a database. Illustrative value, not a real database.
process.env.DATABASE_URL ??= "postgresql://user:password@localhost:5432/kaipu_test";
const { baseConfig, getCustomSession } = await import("@kaipu/infra-auth");

const SECRET = "test-secret-at-least-32-characters-long!!";
const BASE_URL = "http://localhost:3000";
const PASSWORD = "owner-password-1";

const completeEnv: OperatorEnv = {
  CONSOLE_ADMIN_USER_IDS: "operator-1",
  ACCESS_TEAM_DOMAIN: TEAM_DOMAIN,
  ACCESS_AUD: AUD,
  OPERATOR_ACCESS_EMAIL: OWNER_EMAIL,
};

type Db = Record<string, unknown[]>;

const emptyDb = (): Db => ({
  user: [],
  session: [],
  account: [],
  verification: [],
  featureState: [],
  featureGrant: [],
});

function createAuth(db: Db, env: OperatorEnv) {
  return betterAuth({
    ...baseConfig,
    database: memoryAdapter(db),
    secret: SECRET,
    baseURL: BASE_URL,
    trustedOrigins: [BASE_URL],
    // Better Auth turns the origin check off when NODE_ENV is "test"; production runs with it on.
    advanced: { ...baseConfig.advanced, disableOriginCheck: false },
    plugins: [
      ...(baseConfig.plugins ?? []),
      customSession(getCustomSession, baseConfig),
      features({
        registry: featureRegistry,
        access: operatorAccess(parseOperatorConfig(env)),
      }),
    ],
  });
}

type TestAuth = ReturnType<typeof createAuth>;

function request(
  auth: TestAuth,
  path: string,
  init: { cookie?: string; body?: object; headers?: Record<string, string> } = {},
) {
  const headers: Record<string, string> = {
    origin: BASE_URL,
    ...(init.cookie ? { cookie: init.cookie } : {}),
    ...init.headers,
  };
  const body = init.body ? JSON.stringify(init.body) : undefined;
  if (body) headers["content-type"] = "application/json";
  return auth.handler(
    new Request(`${BASE_URL}/api/auth${path}`, {
      method: body ? "POST" : "GET",
      headers,
      body,
    }),
  );
}

/** Signs up a user and returns the live browser cookie and the operator auth around the env. */
async function operatorSetup(env: OperatorEnv = completeEnv) {
  const db = emptyDb();
  const auth = createAuth(db, env);
  const res = await request(auth, "/sign-up/email", {
    body: { email: OWNER_EMAIL, password: PASSWORD, name: "Owner" },
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { user: { id: string } };
  const cookie = res.headers
    .getSetCookie()
    .map((raw) => raw.split(";")[0])
    .join("; ");
  return { db, auth, userId: body.user.id, cookie };
}

const stubJwks = () => {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url !== `${TEAM_DOMAIN}/cdn-cgi/access/certs`) {
      throw new Error(`unexpected network call in a test: ${url}`);
    }
    return Response.json(await accessJwks());
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};

/** Operator env whose allowlist contains the user that sign-up generated. */
const envFor = (userId: string, overrides: Partial<OperatorEnv> = {}): OperatorEnv => ({
  ...completeEnv,
  CONSOLE_ADMIN_USER_IDS: userId,
  ...overrides,
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("features database schema check", () => {
  it("passes Better Auth's real Drizzle schema check with features() installed", async () => {
    // No cookie means getSession answers without querying Postgres; the adapter schema check still runs.
    const auth = betterAuth({
      ...baseConfig,
      secret: SECRET,
      baseURL: BASE_URL,
      plugins: [...(baseConfig.plugins ?? []), features({ registry: featureRegistry })],
    });
    await expect(auth.api.getSession({ headers: new Headers() })).resolves.toBeNull();
  });
});

type AdminRoute = { name: string; path: string; body?: object };

const adminRoutes: AdminRoute[] = [
  { name: "config", path: "/features/config" },
  { name: "list", path: "/features/list" },
  { name: "stats", path: "/features/stats" },
  {
    name: "set-state",
    path: "/features/set-state",
    body: { key: "workspace-directory", mode: "on", optInAllowed: false },
  },
  {
    name: "grant",
    path: "/features/grant",
    body: { key: "workspace-directory", userId: "someone-else" },
  },
  {
    name: "revoke",
    path: "/features/revoke",
    body: { key: "workspace-directory", userId: "someone-else" },
  },
  { name: "grants", path: "/features/grants?key=workspace-directory" },
];

describe("features admin routes behind the two proofs", () => {
  it("allows an allowlisted user with a valid Access token, and changes a flag", async () => {
    stubJwks();
    const db = emptyDb();
    const probe = createAuth(db, {});
    const signUpRes = await request(probe, "/sign-up/email", {
      body: { email: OWNER_EMAIL, password: PASSWORD, name: "Owner" },
    });
    expect(signUpRes.status).toBe(200);
    const { user } = (await signUpRes.json()) as { user: { id: string } };
    const cookie = signUpRes.headers
      .getSetCookie()
      .map((raw) => raw.split(";")[0])
      .join("; ");

    const auth = createAuth(db, envFor(user.id));
    const token = await mintToken();

    const config = await request(auth, "/features/config", {
      cookie,
      headers: { "cf-access-jwt-assertion": token },
    });
    expect(config.status).toBe(200);
    const configBody = (await config.json()) as {
      features: { key: string; default: boolean }[];
    };
    expect(configBody.features).toEqual([
      { key: "synced-workspaces", default: false, labs: false },
      { key: "workspace-directory", default: false, labs: false },
    ]);

    const setState = await request(auth, "/features/set-state", {
      cookie,
      headers: { "cf-access-jwt-assertion": token },
      body: { key: "workspace-directory", mode: "on", optInAllowed: false },
    });
    expect(setState.status).toBe(200);
    expect(db.featureState).toHaveLength(1);

    const me = await request(auth, "/features/me");
    expect(me.status).toBe(200);
    expect(await me.json()).toEqual({
      flags: { "synced-workspaces": false, "workspace-directory": true },
      version: 1,
    });
  });

  it("refuses no session even with a valid Access token", async () => {
    stubJwks();
    const { db } = await operatorSetup();
    const token = await mintToken();
    const auth = createAuth(db, completeEnv);
    const res = await request(auth, "/features/config", {
      headers: { "cf-access-jwt-assertion": token },
    });
    expect(res.status).toBe(401);
  });

  it.each(adminRoutes)(
    "refuses an allowlisted user without a token on $name",
    async ({ path, body }) => {
      stubJwks();
      const { db, userId, cookie } = await operatorSetup();
      const auth = createAuth(db, envFor(userId));
      const res = await request(auth, path, { cookie, ...(body ? { body } : {}) });
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({
        code: "POLICY_DENIED",
        policy: "cloudflare-access",
      });
    },
  );

  it.each(adminRoutes)(
    "refuses a valid Access token for a non-allowlisted user on $name",
    async ({ path, body }) => {
      stubJwks();
      const { db, cookie } = await operatorSetup();
      const auth = createAuth(db, { ...completeEnv, CONSOLE_ADMIN_USER_IDS: "someone-else" });
      const res = await request(auth, path, {
        cookie,
        ...(body ? { body } : {}),
        headers: { "cf-access-jwt-assertion": await mintToken() },
      });
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ code: "POLICY_DENIED", policy: "operator" });
    },
  );

  it.each([
    ["a forged signature", { forged: true }],
    ["an expired token", { expiresIn: -3600 }],
    ["a wrong audience", { aud: "b".repeat(64) }],
    ["a wrong issuer", { issuer: "https://other.cloudflareaccess.com" }],
    ["another person's email", { email: "someone@example.com" }],
  ])("refuses an allowlisted user with %s", async (_label, options) => {
    stubJwks();
    const { db, userId, cookie } = await operatorSetup();
    const auth = createAuth(db, envFor(userId));
    const res = await request(auth, "/features/config", {
      cookie,
      headers: { "cf-access-jwt-assertion": await mintToken(options) },
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "POLICY_DENIED", policy: "cloudflare-access" });
  });

  it("refuses the spoofed email header alone", async () => {
    stubJwks();
    const { db, userId, cookie } = await operatorSetup();
    const auth = createAuth(db, envFor(userId));
    const res = await request(auth, "/features/config", {
      cookie,
      headers: { "Cf-Access-Authenticated-User-Email": OWNER_EMAIL },
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "POLICY_DENIED", policy: "cloudflare-access" });
  });

  it.each([
    ["CONSOLE_ADMIN_USER_IDS", ""],
    ["CONSOLE_ADMIN_USER_IDS", " , , "],
    ["ACCESS_TEAM_DOMAIN", ""],
    ["ACCESS_TEAM_DOMAIN", "https://team.example.com"],
    ["ACCESS_AUD", ""],
    ["ACCESS_AUD", "not-64-hex"],
    ["OPERATOR_ACCESS_EMAIL", ""],
    ["OPERATOR_ACCESS_EMAIL", "not-an-email"],
  ] as const)("refuses when %s is %j and auth creation does not throw", async (key, value) => {
    stubJwks();
    const { db, userId, cookie } = await operatorSetup();
    const overrides = { [key]: value } as Partial<OperatorEnv>;
    const env =
      key === "CONSOLE_ADMIN_USER_IDS"
        ? { ...completeEnv, ...overrides }
        : envFor(userId, overrides);
    let auth: TestAuth | undefined;
    expect(() => {
      auth = createAuth(db, env);
    }).not.toThrow();
    const res = await request(auth!, "/features/config", {
      cookie,
      headers: { "cf-access-jwt-assertion": await mintToken() },
    });
    expect(res.status).toBe(403);
  });
});

describe("existing auth routes are unaffected", () => {
  it("get-session still answers the signed-in user with features() installed", async () => {
    stubJwks();
    const { db, userId, cookie } = await operatorSetup();
    const auth = createAuth(db, envFor(userId));
    const res = await request(auth, "/get-session", { cookie });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { user: { email: string; id: string } };
    expect(body.user).toMatchObject({ email: OWNER_EMAIL, id: userId });
  });
});

describe("GET /features/me", () => {
  it("answers both flags false with no stored rows", async () => {
    const db = emptyDb();
    const auth = createAuth(db, completeEnv);
    const res = await request(auth, "/features/me");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      flags: { "synced-workspaces": false, "workspace-directory": false },
      version: 1,
    });
    expect(db.featureState).toEqual([]);
    expect(db.featureGrant).toEqual([]);
  });
});
