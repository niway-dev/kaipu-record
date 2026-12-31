import { afterEach, describe, expect, it, vi } from "vitest";
import { FREE_ENTITLEMENTS } from "@shared/entitlements";
import { getEntitlements, getSession, getSignInOptions, signOutRemote } from "./auth-client";

const config = { serverUrl: "http://localhost:3000" };

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("getSession", () => {
  it("resolves the session on 200", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ user: { id: "user-1", email: "a@b.com", name: "A" } }), {
          status: 200,
        }),
      ),
    );
    await expect(getSession(config, "tok")).resolves.toEqual({
      userId: "user-1",
      email: "a@b.com",
      name: "A",
    });
  });

  it("resolves null on a confirmed 401 — the session is genuinely gone", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 401 })));
    await expect(getSession(config, "tok")).resolves.toBeNull();
  });

  it("resolves null (does not reject) on better-auth's 200 + null body — the common expiry path", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("null", { status: 200 })));
    await expect(getSession(config, "tok")).resolves.toBeNull();
  });

  it("resolves null on a 200 with a body that carries no user", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}", { status: 200 })));
    await expect(getSession(config, "tok")).resolves.toBeNull();
  });

  it("REJECTS (does not resolve null) on a network failure — the caller must not treat this the same as a 401", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));
    await expect(getSession(config, "tok")).rejects.toThrow();
  });

  it("rejects on a non-401 error status too (e.g. 500) — only 401 means null", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 500 })));
    await expect(getSession(config, "tok")).rejects.toThrow();
  });
});

describe("signOutRemote", () => {
  it("resolves on success", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 200 })));
    await expect(signOutRemote(config, "tok")).resolves.toBeUndefined();
  });

  it("does not throw on failure — best-effort by contract", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));
    await expect(signOutRemote(config, "tok")).resolves.toBeUndefined();
  });
});

describe("getEntitlements", () => {
  // An answer without `cloudUploads`: it is defaulted. `cloudStorageBytes` is required.
  const PRO_BODY = {
    plan: "pro",
    status: "active",
    currentPeriodEnd: null,
    features: { watermarkRemoval: true, cloudStorageBytes: 15_000_000_000 },
  };

  const answer = (features: Record<string, unknown>): Response =>
    new Response(JSON.stringify({ data: { ...PRO_BODY, features }, error: null }), {
      status: 200,
    });

  it("unwraps the { data } envelope, sends the bearer token, and defaults the feature flags the body omits", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ data: PRO_BODY, error: null }), { status: 200 }),
      );
    vi.stubGlobal("fetch", fetchMock);

    await expect(getEntitlements(config, "tok")).resolves.toEqual({
      ...PRO_BODY,
      features: {
        watermarkRemoval: true,
        cloudUploads: false,
        cloudStorageBytes: 15_000_000_000,
      },
    });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("http://localhost:3000/api/v1/me/entitlements");
    expect(new Headers(init.headers).get("Authorization")).toBe("Bearer tok");
  });

  it.each([null, 0])("keeps a cloud capacity of %s as the server sent it", async (capacity) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(answer({ cloudStorageBytes: capacity })));
    const entitlements = await getEntitlements(config, "tok");
    expect(entitlements.features.cloudStorageBytes).toBe(capacity);
  });

  it.each([{}, { cloudStorageBytes: "250" }, { cloudStorageBytes: -1 }])(
    "rejects an answer whose capacity is missing or not a capacity (%j)",
    async (features) => {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(answer(features)));
      await expect(getEntitlements(config, "tok")).rejects.toThrow("cloudStorageBytes");
    },
  );

  it("rejects on a network failure so the caller keeps its cached copy", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));
    await expect(getEntitlements(config, "tok")).rejects.toThrow();
  });

  it("rejects on a non-2xx status — never silently downgrades to free", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 500 })));
    await expect(getEntitlements(config, "tok")).rejects.toThrow();
  });

  it("defaults watermarkRemoval to false too when the body omits it", async () => {
    const bare = {
      plan: "free",
      status: "active",
      currentPeriodEnd: null,
      features: { cloudStorageBytes: FREE_ENTITLEMENTS.features.cloudStorageBytes },
    };
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ data: bare, error: null }), { status: 200 }),
        ),
    );

    await expect(getEntitlements(config, "tok")).resolves.toEqual({
      ...bare,
      features: FREE_ENTITLEMENTS.features,
    });
  });

  it("passes the account id and the admin flag through untouched, and does not invent them", async () => {
    const stub = (data: unknown): void =>
      void vi.stubGlobal(
        "fetch",
        vi
          .fn()
          .mockResolvedValue(new Response(JSON.stringify({ data, error: null }), { status: 200 })),
      );
    stub({ ...PRO_BODY, userId: "u1", admin: true });
    await expect(getEntitlements(config, "tok")).resolves.toMatchObject({
      userId: "u1",
      admin: true,
    });

    // An older server sends neither: they stay absent, which the auth store reads as not admin.
    stub(PRO_BODY);
    const older = await getEntitlements(config, "tok");
    expect(older).not.toHaveProperty("admin");
    expect(older).not.toHaveProperty("userId");
  });

  it("rejects when the envelope carries an error instead of data", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ data: null, error: { message: "nope" } }), { status: 200 }),
        ),
    );
    await expect(getEntitlements(config, "tok")).rejects.toThrow();
  });
});

describe("getSignInOptions", () => {
  const serverUrl = "http://localhost:3000";
  const webUrl = "https://web.test";
  const BOTH = { google: true, emailPassword: true, forgotPasswordUrl: null };
  const document = (authMethods: object): Response =>
    new Response(
      JSON.stringify({
        product: "kaipu",
        protocolVersion: 1,
        name: "Test server",
        webUrl,
        authMethods,
        signup: "open",
        capabilities: { cloudUploads: true, workspaceDirectory: true },
      }),
      { status: 200 },
    );

  it("offers what the server's discovery document says, with the reset link on the web", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(document({ emailPassword: true, google: false, passwordReset: true }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(getSignInOptions({ serverUrl }, webUrl)).resolves.toEqual({
      google: false,
      emailPassword: true,
      forgotPasswordUrl: "https://web.test/auth/forgot-password",
    });
    expect(String(fetchMock.mock.calls[0]![0])).toBe(
      "http://localhost:3000/.well-known/kaipu.json",
    );
  });

  it("shows no reset link when the server cannot send one, or the web address is unknown", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(document({ emailPassword: true, google: true, passwordReset: false })),
    );
    await expect(getSignInOptions({ serverUrl }, webUrl)).resolves.toEqual(BOTH);

    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(document({ emailPassword: true, google: true, passwordReset: true })),
    );
    await expect(getSignInOptions({ serverUrl }, undefined)).resolves.toEqual(BOTH);
  });

  it.each([
    ["a server without the document", () => Promise.resolve(new Response(null, { status: 404 }))],
    ["an unreadable document", () => Promise.resolve(new Response("{}", { status: 200 }))],
    ["no connection", () => Promise.reject(new TypeError("fetch failed"))],
    [
      "an answer over the size limit",
      () => Promise.resolve(new Response("x".repeat(65 * 1024), { status: 200 })),
    ],
  ])("offers both ways with %s", async (_name, answer) => {
    vi.stubGlobal("fetch", vi.fn().mockImplementation(answer));
    await expect(getSignInOptions({ serverUrl }, webUrl)).resolves.toEqual(BOTH);
  });

  it("does not follow a redirect to another origin", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(null, { status: 302, headers: { location: "https://elsewhere.test/x" } }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(getSignInOptions({ serverUrl }, webUrl)).resolves.toEqual(BOTH);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0]).toMatchObject([
      expect.anything(),
      { redirect: "manual", credentials: "omit" },
    ]);
  });
});
