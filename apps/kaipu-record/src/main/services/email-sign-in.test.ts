/** `signInWithEmail` against a local stand-in for the server's auth routes. */
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { signInWithEmail } from "./email-sign-in";

const PASSWORD = "correct horse battery";
const USER = { id: "u1", email: "ada@example.com", name: "Ada" };
const signIn = { intent: "sign-in", email: USER.email, password: PASSWORD } as const;

interface Seen {
  url: string;
  headers: IncomingHttpHeaders;
  body: unknown;
}
interface Answer {
  status: number;
  headers?: Record<string, string>;
  body?: unknown;
}

let server: Server;
let serverUrl: string;
const seen: Seen[] = [];
let answer: Answer;

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      seen.push({ url: req.url!, headers: req.headers, body: JSON.parse(body) });
      res.writeHead(answer.status, { "Content-Type": "application/json", ...answer.headers });
      res.end(JSON.stringify(answer.body ?? {}));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  serverUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(() => {
  seen.length = 0;
  vi.restoreAllMocks();
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

describe("signInWithEmail", () => {
  it("posts the form with the app's origin and returns the signed token", async () => {
    answer = { status: 200, headers: { "set-auth-token": "signed.tok" }, body: { user: USER } };

    await expect(signInWithEmail({ serverUrl }, signIn)).resolves.toEqual({
      token: "signed.tok",
      userId: "u1",
      email: USER.email,
      name: "Ada",
    });

    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe("/api/auth/sign-in/email");
    expect(seen[0]!.headers.origin).toBe("kaipu-record://app");
    expect(seen[0]!.body).toEqual({ email: USER.email, password: PASSWORD });
  });

  it("creates an account with the name, and reads the token from the session cookie", async () => {
    answer = {
      status: 200,
      headers: { "set-cookie": "better-auth.session_token=ab%2Bc.sig%3D; Path=/; HttpOnly" },
      body: { user: USER },
    };

    await expect(
      signInWithEmail({ serverUrl }, { ...signIn, intent: "sign-up", name: "Ada" }),
    ).resolves.toMatchObject({ token: "ab+c.sig=" });

    expect(seen[0]!.url).toBe("/api/auth/sign-up/email");
    expect(seen[0]!.body).toEqual({ email: USER.email, password: PASSWORD, name: "Ada" });
  });

  it.each([
    [401, "INVALID_EMAIL_OR_PASSWORD", "invalid-credentials"],
    [401, undefined, "invalid-credentials"],
    [429, undefined, "throttled"],
    [422, "SIGNUP_NOT_ALLOWED", "signup-not-allowed"],
    [400, "PASSWORD_TOO_SHORT", "password-too-short"],
    [400, "INVALID_EMAIL", "invalid-email"],
    [422, "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL", "account-exists"],
    [403, "INVALID_ORIGIN", "server"],
    [500, undefined, "server"],
  ])("reads %i %s as %s, repeating nothing that was sent", async (status, code, kind) => {
    answer = { status, body: { code, message: `server says ${PASSWORD}` } };
    const error = await signInWithEmail({ serverUrl }, signIn).catch((e: unknown) => e);
    expect(error).toEqual({ kind });
  });

  it("is a server error when the answer carries no session", async () => {
    answer = { status: 200, body: { user: USER } };
    await expect(signInWithEmail({ serverUrl }, signIn)).rejects.toEqual({ kind: "server" });
  });

  it("does not follow a redirect with the password", async () => {
    answer = { status: 307, headers: { Location: `${serverUrl}/elsewhere` } };
    await expect(signInWithEmail({ serverUrl }, signIn)).rejects.toEqual({ kind: "network" });
    expect(seen).toHaveLength(1);
  });

  it("is a network error when the server cannot be reached", async () => {
    await expect(signInWithEmail({ serverUrl: "http://127.0.0.1:1" }, signIn)).rejects.toEqual({
      kind: "network",
    });
  });

  it("logs nothing", async () => {
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((method) =>
      vi.spyOn(console, method),
    );
    answer = { status: 401 };
    await signInWithEmail({ serverUrl }, signIn).catch(() => {});
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});
