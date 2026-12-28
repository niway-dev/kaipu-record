import { afterEach, describe, expect, it, vi } from "vitest";
import { AUD, OWNER_EMAIL, TEAM_DOMAIN, accessJwks, mintToken } from "./access-test-support";
import {
  hasOperatorAccess,
  isOperator,
  operatorAccess,
  parseOperatorConfig,
  type OperatorEnv,
} from "./operator";

const complete: OperatorEnv = {
  CONSOLE_ADMIN_USER_IDS: "operator-1",
  ACCESS_TEAM_DOMAIN: TEAM_DOMAIN,
  ACCESS_AUD: AUD,
  OPERATOR_ACCESS_EMAIL: OWNER_EMAIL,
};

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

const tokenRequest = async (token: string) =>
  new Request("https://api.example.test/api/auth/features/config", {
    headers: { "cf-access-jwt-assertion": token },
  });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("parseOperatorConfig", () => {
  it("reads the allowlist and Access settings, in lower case", () => {
    expect(
      parseOperatorConfig({
        ...complete,
        CONSOLE_ADMIN_USER_IDS: " operator-1 , , operator-2 ",
        ACCESS_TEAM_DOMAIN: "HTTPS://Team.CloudflareAccess.com",
        ACCESS_AUD: AUD.toUpperCase(),
        OPERATOR_ACCESS_EMAIL: " Owner@Example.com ",
      }),
    ).toEqual({
      userIds: new Set(["operator-1", "operator-2"]),
      access: { teamDomain: TEAM_DOMAIN, aud: AUD, email: OWNER_EMAIL },
    });
  });

  it("accepts a trailing slash on the team domain", async () => {
    stubJwks();
    const config = parseOperatorConfig({ ...complete, ACCESS_TEAM_DOMAIN: `${TEAM_DOMAIN}/` });
    expect(config.access).not.toBeNull();
    expect(await hasOperatorAccess(await tokenRequest(await mintToken()), config)).toBe(true);
  });

  it("is closed, without throwing, when nothing is set", () => {
    expect(parseOperatorConfig({})).toEqual({ userIds: new Set(), access: null });
  });

  it.each([
    ["CONSOLE_ADMIN_USER_IDS", ""],
    ["CONSOLE_ADMIN_USER_IDS", " , , "],
    ["ACCESS_TEAM_DOMAIN", ""],
    ["ACCESS_TEAM_DOMAIN", "https://team.example.com"],
    ["ACCESS_AUD", ""],
    ["ACCESS_AUD", "not-64-hex"],
    ["ACCESS_AUD", "a".repeat(63)],
    ["OPERATOR_ACCESS_EMAIL", ""],
    ["OPERATOR_ACCESS_EMAIL", "owner@example.com,other@example.com"],
    ["OPERATOR_ACCESS_EMAIL", "not-an-email"],
  ] as const)("denies when %s is %j", (key, value) => {
    const config = parseOperatorConfig({ ...complete, [key]: value });
    if (key === "CONSOLE_ADMIN_USER_IDS") {
      expect(isOperator("operator-1", config)).toBe(false);
    } else {
      expect(config.access).toBeNull();
    }
  });
});

describe("isOperator", () => {
  it("matches only an allowlisted user id", () => {
    const config = parseOperatorConfig(complete);
    expect(isOperator("operator-1", config)).toBe(true);
    expect(isOperator("someone-else", config)).toBe(false);
    expect(isOperator("", config)).toBe(false);
  });

  it("never matches an empty id against an empty allowlist", () => {
    const config = parseOperatorConfig({ ...complete, CONSOLE_ADMIN_USER_IDS: " , " });
    expect(isOperator("", config)).toBe(false);
  });
});

describe("hasOperatorAccess", () => {
  it("grants the owner's valid token and denies no request", async () => {
    stubJwks();
    const config = parseOperatorConfig(complete);
    expect(await hasOperatorAccess(await tokenRequest(await mintToken()), config)).toBe(true);
    expect(await hasOperatorAccess(null, config)).toBe(false);
  });

  it("denies when Access is not configured, without fetching any key", async () => {
    const fetchMock = stubJwks();
    const config = parseOperatorConfig({ ...complete, ACCESS_AUD: "" });
    expect(await hasOperatorAccess(await tokenRequest(await mintToken()), config)).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never trusts the spoofable email header", async () => {
    const fetchMock = stubJwks();
    const request = new Request("https://api.example.test/api/auth/features/config", {
      headers: { "Cf-Access-Authenticated-User-Email": OWNER_EMAIL },
    });
    expect(await hasOperatorAccess(request, parseOperatorConfig(complete))).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["another email", { email: "someone@example.com" }],
    ["forged signature", { forged: true }],
    ["expired", { expiresIn: -3600 }],
    ["wrong audience", { aud: "b".repeat(64) }],
    ["wrong issuer", { issuer: "https://other.cloudflareaccess.com" }],
  ])("denies a token with %s", async (_label, options) => {
    stubJwks();
    const request = await tokenRequest(await mintToken(options));
    expect(await hasOperatorAccess(request, parseOperatorConfig(complete))).toBe(false);
  });
});

describe("operatorAccess", () => {
  it("is an all-mode chain of both proofs", async () => {
    stubJwks();
    const config = parseOperatorConfig(complete);
    const access = operatorAccess(config);
    expect(access.mode).toBe("all");
    expect(access.policies.map((policy) => policy.id)).toEqual(["operator", "cloudflare-access"]);
    const request = await tokenRequest(await mintToken());
    const user = { id: "operator-1", email: OWNER_EMAIL };
    const checks = await Promise.all(
      access.policies.map((policy) => policy.check({ user, ctx: {}, request })),
    );
    expect(checks).toEqual([true, true]);

    const noToken = await Promise.all(
      access.policies.map((policy) =>
        policy.check({ user, ctx: {}, request: new Request("https://api.example.test/") }),
      ),
    );
    expect(noToken).toEqual([true, false]);

    const notListed = await Promise.all(
      access.policies.map((policy) =>
        policy.check({ user: { ...user, id: "someone-else" }, ctx: {}, request }),
      ),
    );
    expect(notListed).toEqual([false, true]);
  });
});
