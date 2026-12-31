/**
 * The whole browser sign-in with nothing faked but Electron and the browser: the real client
 * plugin, the real listener, and a real Better Auth server with the server half of the plugin.
 * The "web page" is a sign-in request with the query the app opened the browser with.
 */
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { electron } from "@better-auth/electron";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { toNodeHandler } from "better-auth/node";
import { bearer } from "better-auth/plugins";
import { DESKTOP_AUTH_CLIENT_ID, DESKTOP_AUTH_ORIGIN } from "@kaipu/domain/constants";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const opened = vi.hoisted(() => [] as string[]);

vi.mock("electron", () => {
  const electronModule = {
    app: { userAgentFallback: "kaipu-test" },
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: (value: string) => Buffer.from(value),
      decryptString: (value: Buffer) => value.toString(),
    },
    shell: { openExternal: async (url: string) => void opened.push(url) },
    webContents: { getFocusedWebContents: () => null },
  };
  return { default: electronModule, ...electronModule };
});

import { createBrowserSignInClient, type BrowserSignInClient } from "./browser-sign-in";
import { startLoopbackListener } from "./loopback-listener";
import type { SignInResult } from "./auth-client";
import { signInWithEmail } from "./email-sign-in";

const EMAIL = "ada@example.com";
const PASSWORD = "correct horse battery";
const WEB_URL = "http://web.test";
const PAGES = {
  done: { lang: "en", title: "You are signed in", body: "Return to Kaipu." },
  failed: { lang: "en", title: "Sign-in did not finish", body: "Return to Kaipu to try again." },
};

let server: Server;
let serverUrl: string;
/** Set to make the server take the code exchange and never answer it. */
let stallExchange = false;
let client: BrowserSignInClient | undefined;

beforeAll(async () => {
  Object.defineProperty(process, "type", { value: "browser", configurable: true });
  server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  serverUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const auth = betterAuth({
    baseURL: serverUrl,
    secret: "a-test-secret-that-is-long-enough-000000",
    database: memoryAdapter({ user: [], session: [], account: [], verification: [] }),
    emailAndPassword: { enabled: true },
    trustedOrigins: [WEB_URL, DESKTOP_AUTH_ORIGIN, "kaipu-record://app"],
    plugins: [bearer({ requireSignature: true }), electron({ clientID: DESKTOP_AUTH_CLIENT_ID })],
    logger: { disabled: true },
  });
  const handler = toNodeHandler(auth);
  server.on("request", (req, res) => {
    if (stallExchange && req.url?.startsWith("/api/auth/electron/token")) return;
    void handler(req, res);
  });
  await webPost("/sign-up/email", { email: EMAIL, password: PASSWORD, name: "Ada" });
});

afterEach(() => {
  client?.close();
  opened.length = 0;
  stallExchange = false;
});

afterAll(async () => {
  Reflect.deleteProperty(process, "type");
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

function webPost(path: string, body: unknown): Promise<Response> {
  return fetch(`${serverUrl}/api/auth${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: WEB_URL },
    body: JSON.stringify(body),
  });
}

/** The person signs in on the page the app opened; the page ends up holding the code. */
async function signInOnWeb(openedUrl: string): Promise<{ code: string; state: string }> {
  const url = new URL(openedUrl);
  const response = await webPost(`/sign-in/email?${url.searchParams}`, {
    email: EMAIL,
    password: PASSWORD,
  });
  const cookie = response.headers
    .getSetCookie()
    .find((value) => value.startsWith(`better-auth.${DESKTOP_AUTH_CLIENT_ID}=`));
  const code = cookie!.slice(cookie!.indexOf("=") + 1, cookie!.indexOf(";"));
  return { code, state: url.searchParams.get("state")! };
}

/** A request from the browser (or anything else) to the listener. */
function callback(port: number, code: string, state: string): Promise<number | "refused"> {
  return new Promise((resolve) => {
    const req = request(
      { host: "127.0.0.1", port, path: `/callback?${new URLSearchParams({ code, state })}` },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode!));
      },
    );
    req.on("error", () => resolve("refused"));
    req.end();
  });
}

const portOf = (openedUrl: string): number => Number(new URL(openedUrl).searchParams.get("port"));

const encode = (value: object): string => Buffer.from(JSON.stringify(value)).toString("base64url");

function setup() {
  const onReturn = vi.fn();
  const results: SignInResult[] = [];
  const signIn = createBrowserSignInClient(
    { serverUrl, webUrl: WEB_URL },
    { pages: () => PAGES, onReturn },
  );
  client = signIn;
  const onCode = vi.fn(async (code: string) => {
    results.push(await signIn.exchange(code));
    return true;
  });
  return { signIn, onCode, onReturn, results };
}

describe("browser sign-in over the listener on this computer", () => {
  it("opens the web page with the port, takes the code back and holds a working session", async () => {
    const { signIn, onCode, onReturn, results } = setup();

    await signIn.begin("sign-in", onCode);
    const url = new URL(opened[0]!);
    expect(`${url.origin}${url.pathname}`).toBe(`${WEB_URL}/auth/desktop`);
    expect(url.searchParams.get("client_id")).toBe(DESKTOP_AUTH_CLIENT_ID);
    expect(url.searchParams.get("code_challenge")).toBeTruthy();

    const { code, state } = await signInOnWeb(opened[0]!);
    expect(await callback(portOf(opened[0]!), code, state)).toBe(200);

    expect(onReturn).toHaveBeenCalledOnce();
    expect(results[0]).toMatchObject({ email: EMAIL, name: "Ada" });
    const session = await fetch(`${serverUrl}/api/auth/get-session`, {
      headers: { Authorization: `Bearer ${results[0]!.token}` },
    });
    expect((await session.json())?.user.email).toBe(EMAIL);

    // Replay: the listener is gone.
    expect(await callback(portOf(opened[0]!), code, state)).toBe("refused");
  });

  it("a forged callback with an unknown state does not use up the real attempt", async () => {
    const { signIn, onCode } = setup();
    await signIn.begin("sign-in", onCode);
    const port = portOf(opened[0]!);
    const real = await signInOnWeb(opened[0]!);

    const forged = encode({ identifier: "forged", state: "forged-state" });
    expect(await callback(port, forged, "forged-state")).toBe(400);
    // The right state in the query, but not the one inside the code.
    expect(await callback(port, forged, real.state)).toBe(400);
    expect(await callback(port, "not a code", real.state)).toBe(400);
    expect(onCode).not.toHaveBeenCalled();

    expect(await callback(port, real.code, real.state)).toBe(200);
    expect(onCode).toHaveBeenCalledOnce();
  });

  it("a second attempt closes the first, and the first attempt's code does not finish it", async () => {
    const { signIn, onCode } = setup();
    await signIn.begin("sign-in", onCode);
    const first = await signInOnWeb(opened[0]!);
    await signIn.begin("sign-in", onCode);

    expect(await callback(portOf(opened[0]!), first.code, first.state)).toBe("refused");
    expect(await callback(portOf(opened[1]!), first.code, first.state)).toBe(400);
    expect(onCode).not.toHaveBeenCalled();
  });

  it("takes the code pasted by hand, with the listener still open or timed out", async () => {
    const open = setup().signIn;
    await open.begin("sign-in", async () => true);
    const first = await signInOnWeb(opened[0]!);
    await expect(open.exchange(first.code)).resolves.toMatchObject({ email: EMAIL });
    open.close();

    const short = createBrowserSignInClient(
      { serverUrl, webUrl: WEB_URL },
      {
        pages: () => PAGES,
        listen: (options) => startLoopbackListener({ ...options, timeoutMs: 20 }),
      },
    );
    client = short;
    await short.begin("sign-in", async () => true);
    const late = await signInOnWeb(opened[1]!);
    await new Promise((resolve) => setTimeout(resolve, 80));

    expect(await callback(portOf(opened[1]!), late.code, late.state)).toBe("refused");
    await expect(short.exchange(late.code)).resolves.toMatchObject({ email: EMAIL });
  });

  it("a code from a cancelled or superseded attempt signs nobody in, pasted or not", async () => {
    const { signIn, onCode } = setup();
    await signIn.begin("sign-in", onCode);
    const cancelled = await signInOnWeb(opened[0]!);
    signIn.close();
    await expect(signIn.exchange(cancelled.code)).rejects.toEqual({ kind: "state-mismatch" });

    // Two presses in a row: the second does not wait for the first to finish opening.
    await Promise.all([signIn.begin("sign-in", onCode), signIn.begin("sign-in", onCode)]);
    const current = await signInOnWeb(opened.at(-1)!);
    for (const url of opened.slice(1, -1)) {
      const superseded = await signInOnWeb(url);
      await expect(signIn.exchange(superseded.code)).rejects.toEqual({ kind: "state-mismatch" });
    }
    await expect(signIn.exchange(current.code)).resolves.toMatchObject({ email: EMAIL });
  });

  it("gives up on a server that never answers the exchange", async () => {
    const signIn = createBrowserSignInClient(
      { serverUrl, webUrl: WEB_URL },
      { pages: () => PAGES, exchangeTimeoutMs: 200 },
    );
    client = signIn;
    await signIn.begin("sign-in", async () => true);
    const { code } = await signInOnWeb(opened[0]!);
    stallExchange = true;

    await expect(signIn.exchange(code)).rejects.toEqual({ kind: "network" });
  });

  it("still opens the browser, without a port, when no port can be opened", async () => {
    const signIn = createBrowserSignInClient(
      { serverUrl, webUrl: WEB_URL },
      { pages: () => PAGES, listen: async () => null },
    );
    client = signIn;
    await signIn.begin("sign-up", async () => true);

    const url = new URL(opened[0]!);
    expect(url.searchParams.has("port")).toBe(false);
    expect(url.searchParams.get("intent")).toBe("sign-up");
    const { code } = await signInOnWeb(opened[0]!);
    await expect(signIn.exchange(code)).resolves.toMatchObject({ email: EMAIL });
  });
});

describe("email and password against the same server", () => {
  it("creates an account and signs in with the app's origin, and each token opens a session", async () => {
    const account = { email: "grace@example.com", password: PASSWORD };
    const created = await signInWithEmail(
      { serverUrl },
      { intent: "sign-up", name: "Grace", ...account },
    );
    const signedIn = await signInWithEmail({ serverUrl }, { intent: "sign-in", ...account });

    for (const { token } of [created, signedIn]) {
      const session = await fetch(`${serverUrl}/api/auth/get-session`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect((await session.json())?.user.email).toBe(account.email);
    }
    await expect(
      signInWithEmail({ serverUrl }, { intent: "sign-in", ...account, password: "wrong-password" }),
    ).rejects.toEqual({ kind: "invalid-credentials" });
    await expect(
      signInWithEmail({ serverUrl }, { intent: "sign-up", name: "Grace", ...account }),
    ).rejects.toEqual({ kind: "account-exists" });
  });
});
