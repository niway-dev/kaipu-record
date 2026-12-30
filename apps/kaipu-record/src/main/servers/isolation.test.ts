// A session stays with the server that issued it: the client's base address and its session file
// come from one profile, as `index.ts` wires them.
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "@shared/types/ipc";
import { registerAuth } from "../infrastructure/auth-store";
import { loadOpsFlags } from "../ops-flags";
import { ServerProfiles } from "./profiles";

const handlers = vi.hoisted(
  () => new Map<string, (event: { sender: unknown }, input?: unknown) => unknown>(),
);

vi.mock("electron", () => ({
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(`ENC:${value}`),
    decryptString: (blob: Buffer) => blob.toString().slice(4),
  },
  ipcMain: {
    handle: (channel: string, fn: (event: { sender: unknown }, input?: unknown) => unknown) => {
      handlers.set(channel, fn);
    },
  },
  BrowserWindow: { getAllWindows: () => [] },
}));

const CLOUD = "https://api.cloud.example";
const A = "https://a.example.com";
const B = "https://b.example.com";
const MAIN = { id: "main" };

let userData: string;
let requests: Array<{ origin: string; bearer: string | null }>;

/** Every server issues a token that names it, so a leaked one is recognisable. */
const tokenOf = (origin: string) => `token-of-${new URL(origin).hostname}`;

beforeEach(async () => {
  userData = await mkdtemp(join(tmpdir(), "kaipu-isolation-"));
  requests = [];
  handlers.clear();
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const url = new URL(input);
    requests.push({
      origin: url.origin,
      bearer: new Headers(init?.headers).get("authorization"),
    });
    const user = { id: `user-of-${url.hostname}`, email: "a@example.com", name: "A" };
    if (url.pathname === "/api/auth/sign-in/email") {
      return new Response(JSON.stringify({ user }), {
        headers: { "set-auth-token": tokenOf(url.origin) },
      });
    }
    if (url.pathname === "/api/auth/get-session") return new Response(JSON.stringify({ user }));
    return new Response("{}", { status: 404 });
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await rm(userData, { recursive: true, force: true });
});

/** One launch of the app on whichever server is saved as active. */
function launch() {
  handlers.clear();
  const profiles = new ServerProfiles({ userData, cloudUrl: CLOUD });
  const server = profiles.active;
  const auth = registerAuth(
    { serverUrl: server.origin, directory: server.directory },
    () => ({ webContents: MAIN }) as never,
  );
  const invoke = async (channel: string, input?: unknown) =>
    handlers.get(channel)!({ sender: MAIN }, input);
  return { profiles, server, auth, invoke };
}

describe("sessions across servers", () => {
  it("never sends a server's token to another, and keeps each session for the way back", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const setup = new ServerProfiles({ userData, cloudUrl: CLOUD });
    setup.add(A, "A", { webUrl: A, cloudUploads: true });
    setup.add(B, "B", { webUrl: B, cloudUploads: true });
    setup.setActive(A);

    const onA = launch();
    expect(
      await onA.invoke(IPC_CHANNELS.authEmailSignIn, {
        intent: "sign-in",
        email: "a@example.com",
        password: "secret",
      }),
    ).toMatchObject({ ok: true });
    onA.profiles.setActive(B);

    requests = [];
    const onB = launch();
    expect(await onB.invoke(IPC_CHANNELS.authGetStatus)).toEqual({ kind: "signed-out" });
    expect(onB.auth.getCurrentAccount()).toBeNull();
    await loadOpsFlags({
      serverUrl: onB.server.origin,
      file: join(onB.server.directory, "ops-flags.json"),
      account: onB.auth.getCurrentAccount(),
    });
    expect(existsSync(join(onB.server.directory, "auth.enc"))).toBe(false);
    expect(requests.filter((request) => request.bearer !== null)).toEqual([]);
    await onB.invoke(IPC_CHANNELS.authEmailSignIn, {
      intent: "sign-in",
      email: "a@example.com",
      password: "secret",
    });
    await onB.invoke(IPC_CHANNELS.authGetStatus);
    onB.profiles.setActive(A);

    const backOnA = launch();
    expect(await backOnA.invoke(IPC_CHANNELS.authGetStatus)).toMatchObject({
      kind: "signed-in",
      userId: "user-of-a.example.com",
    });
    expect(backOnA.auth.getCurrentAccount()?.token).toBe(tokenOf(A));

    const sent = requests.filter((request) => request.bearer !== null);
    expect(sent.map((request) => request.origin)).toEqual(expect.arrayContaining([A, B]));
    for (const { origin, bearer } of sent) expect(bearer).toBe(`Bearer ${tokenOf(origin)}`);
  });
});
