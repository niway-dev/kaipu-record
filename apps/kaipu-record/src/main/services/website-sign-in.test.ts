// @vitest-environment node
/**
 * The app reaches Kaipu Cloud through the website, which never passes on `set-auth-token`. What is
 * left is the session cookie, so its token has to be the signed one a bearer request accepts.
 * The auth server here runs the same two plugins as the deployment (`apps/cloud/convex/auth.ts`),
 * and every answer goes through the website's proxy.
 */
import { electron } from "@better-auth/electron";
import { DESKTOP_AUTH_CLIENT_ID, DESKTOP_AUTH_ORIGIN } from "@kaipu/domain/constants";
import { createProxyHandler } from "@kaipu/infra-cloudflare";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { bearer } from "better-auth/plugins";
import { createHash, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DESKTOP_APP_ORIGIN, sessionTokenFromSetCookie } from "./auth-client";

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
  return { post, get };
}

/** The signed token the desktop keeps, proven by signing a bearer request with it. */
async function signedIn(site: ReturnType<typeof website>, response: Response) {
  expect(response.status).toBe(200);
  expect(response.headers.get("set-auth-token")).toBeNull();
  const token = sessionTokenFromSetCookie(response.headers.get("set-cookie"));
  expect(token).toContain(".");
  const session = await site.get("/get-session", { authorization: `Bearer ${token}` });
  expect(await session.json()).toMatchObject({ user: { email: CREDENTIALS.email } });
}

describe("signing in through the website", () => {
  it("gives the app a signed token after an email sign-in", async () => {
    const site = website();
    await site.post("/sign-up/email", { ...CREDENTIALS, name: "Ada" });

    await signedIn(site, await site.post("/sign-in/email", CREDENTIALS));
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

    await signedIn(
      site,
      await site.post(
        "/electron/token",
        { token: code, state, code_verifier: verifier },
        { origin: DESKTOP_AUTH_ORIGIN },
      ),
    );
  });
});
