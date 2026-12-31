// @vitest-environment node
// Why the cookie's signed token must work as a bearer: features/desktop-browser-sign-in.md.
import { electron } from "@better-auth/electron";
import { DESKTOP_AUTH_CLIENT_ID, DESKTOP_AUTH_ORIGIN } from "@kaipu/domain/constants";
import { createProxyHandler } from "@kaipu/infra-cloudflare";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { bearer } from "better-auth/plugins";
import { createHash, randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DESKTOP_APP_ORIGIN, sessionTokenFromSetCookie } from "./auth-client";
import { signInWithEmail } from "./email-sign-in";

const WEBSITE = "https://kaipu.app";
const CREDENTIALS = { email: "ada@example.com", password: "a-long-password-1" };

function website() {
  const auth = betterAuth({
    baseURL: WEBSITE,
    secret: "test-secret-test-secret-test-secret-0123",
    database: memoryAdapter({ user: [], session: [], account: [], verification: [] }),
    emailAndPassword: { enabled: true },
    trustedOrigins: [WEBSITE, DESKTOP_AUTH_ORIGIN, DESKTOP_APP_ORIGIN],
    rateLimit: { enabled: false },
    plugins: [bearer({ requireSignature: true }), electron({ clientID: DESKTOP_AUTH_CLIENT_ID })],
  });
  const proxy = createProxyHandler({
    backendUrl: "https://happy-otter-123.convex.site",
    fetchFn: (request) => auth.handler(request),
  });
  const post = (path: string, body: object, headers: Record<string, string> = {}) =>
    proxy(
      new Request(`${WEBSITE}/api/auth${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: DESKTOP_APP_ORIGIN, ...headers },
        body: JSON.stringify(body),
      }),
    );
  const get = (path: string, headers: Record<string, string>) =>
    proxy(new Request(`${WEBSITE}/api/auth${path}`, { headers }));
  return { proxy, post, get };
}

/** The signed token the desktop keeps, proven by signing a bearer request with it. */
async function signsBearerRequests(site: ReturnType<typeof website>, token: string | null) {
  expect(token).toContain(".");
  const session = await site.get("/get-session", { authorization: `Bearer ${token}` });
  expect(await session.json()).toMatchObject({ user: { email: CREDENTIALS.email } });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("signing in through the website", () => {
  it("gives the app a signed token after an email sign-in", async () => {
    const site = website();
    await site.post("/sign-up/email", { ...CREDENTIALS, name: "Ada" });
    const answers: Response[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const answer = await site.proxy(new Request(url, init));
      answers.push(answer);
      return answer;
    });

    // The release build's server address (features/server-profiles).
    const { token } = await signInWithEmail(
      { serverUrl: WEBSITE },
      { intent: "sign-in", ...CREDENTIALS },
    );

    expect(answers.map((answer) => answer.headers.get("set-auth-token"))).toEqual([null]);
    await signsBearerRequests(site, token);
  });

  it("gives the app a signed token after a sign-in through the browser", async () => {
    const site = website();
    await site.post("/sign-up/email", { ...CREDENTIALS, name: "Ada" });
    const verifier = randomBytes(32).toString("base64url");
    const state = randomBytes(16).toString("base64url");
    const query = new URLSearchParams({
      client_id: DESKTOP_AUTH_CLIENT_ID,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      state,
    });
    const web = await site.post(`/sign-in/email?${query}`, CREDENTIALS, { origin: WEBSITE });
    const { electron_authorization_code: code } = (await web.json()) as {
      electron_authorization_code: string;
    };

    const exchanged = await site.post(
      "/electron/token",
      { token: code, state, code_verifier: verifier },
      { origin: DESKTOP_AUTH_ORIGIN },
    );

    expect(exchanged.status).toBe(200);
    expect(exchanged.headers.get("set-auth-token")).toBeNull();
    await signsBearerRequests(site, sessionTokenFromSetCookie(exchanged.headers.get("set-cookie")));
  });
});
