import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "@shared/types/ipc";
import { registerServerIpc, type ServerIpcDeps } from "./ipc";
import { ServerProfiles } from "./profiles";

const handlers = vi.hoisted(
  () => new Map<string, (event: { sender: unknown }, input?: unknown) => unknown>(),
);

vi.mock("electron", () => ({
  ipcMain: {
    handle: (channel: string, fn: (event: { sender: unknown }, input?: unknown) => unknown) => {
      handlers.set(channel, fn);
    },
  },
}));

const CLOUD = "https://api.cloud.example";
const STUDIO = "https://studio.example.com";
const MAIN = { id: "main" };

const DOCUMENT = {
  product: "kaipu",
  protocolVersion: 1,
  name: "  Studio\n  uploads  ",
  webUrl: "https://web.studio.example",
  authMethods: { emailPassword: true, google: false, passwordReset: true },
  signup: "open",
  capabilities: { cloudUploads: true, workspaceDirectory: false },
};

let userData: string;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  userData = await mkdtemp(join(tmpdir(), "kaipu-server-ipc-"));
  handlers.clear();
  fetchMock = vi.fn(async () => new Response(JSON.stringify(DOCUMENT)));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(userData, { recursive: true, force: true });
});

function setup(): {
  profiles: ServerProfiles;
  deps: { [K in "relaunch" | "signOut" | "hideFromAnalytics"]: ReturnType<typeof vi.fn> };
  refreshActive: () => Promise<boolean>;
  invoke: (channel: string, input?: unknown, sender?: unknown) => Promise<unknown>;
} {
  const profiles = new ServerProfiles({ userData, cloudUrl: CLOUD });
  const deps = {
    relaunch: vi.fn(),
    signOut: vi.fn(async () => {}),
    hideFromAnalytics: vi.fn(),
  };
  const { refreshActive } = registerServerIpc({
    profiles,
    getMainWindow: () => ({ webContents: MAIN }) as never,
    ...(deps as unknown as Pick<ServerIpcDeps, "relaunch" | "signOut" | "hideFromAnalytics">),
  });
  return {
    profiles,
    deps,
    refreshActive,
    invoke: async (channel, input, sender = MAIN) => handlers.get(channel)!({ sender }, input),
  };
}

describe("server IPC", () => {
  it("check reads the server without saving it; add saves it under a one-line name", async () => {
    const { profiles, invoke, deps } = setup();
    const found = { ok: true, origin: STUDIO, name: "Studio uploads" };

    expect(await invoke(IPC_CHANNELS.serversCheck, "studio.example.com")).toEqual(found);
    expect(profiles.list()).toHaveLength(1);

    expect(await invoke(IPC_CHANNELS.serversAdd, "studio.example.com")).toEqual(found);
    expect(profiles.profile(STUDIO)).toMatchObject({ name: "Studio uploads", cloudUploads: true });
    // Its address and name stay out of analytics from the first request on.
    expect(deps.hideFromAnalytics.mock.calls.flatMap(([strings]) => strings)).toEqual(
      expect.arrayContaining([
        STUDIO,
        "studio.example.com",
        "Studio uploads",
        DOCUMENT.webUrl,
        "web.studio.example",
      ]),
    );
    // Adding does not switch.
    expect(deps.relaunch).not.toHaveBeenCalled();
  });

  it("hides the server a refused redirect points at", async () => {
    const { invoke, deps } = setup();
    fetchMock.mockResolvedValue(
      new Response(null, { status: 302, headers: { location: "https://other.example.net/x" } }),
    );

    expect(await invoke(IPC_CHANNELS.serversCheck, "studio.example.com")).toEqual({
      ok: false,
      reason: "redirected",
      redirectOrigin: "https://other.example.net",
    });
    expect(deps.hideFromAnalytics.mock.calls.flatMap(([strings]) => strings)).toEqual(
      expect.arrayContaining(["https://other.example.net", "other.example.net"]),
    );
  });

  it("answers already added, for Kaipu Cloud too, without asking the network", async () => {
    const { invoke, profiles } = setup();
    profiles.add(STUDIO, "Studio", { webUrl: STUDIO, cloudUploads: false });
    for (const address of [CLOUD, "https://studio.example.com/"]) {
      expect(await invoke(IPC_CHANNELS.serversAdd, address)).toEqual({
        ok: false,
        reason: "already-added",
      });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("lists each server with its queued uploads", async () => {
    const { invoke, profiles } = setup();
    profiles.add(STUDIO, "Studio", { webUrl: STUDIO, cloudUploads: true });
    const queue = join(profiles.profile(STUDIO)!.directory, "cloud-transfers");
    await mkdir(queue, { recursive: true });
    await writeFile(
      join(queue, "u.json"),
      JSON.stringify({ transfers: [{ direction: "upload", state: "queued" }] }),
    );

    expect(await invoke(IPC_CHANNELS.serversList)).toEqual([
      {
        origin: CLOUD,
        name: "Kaipu Cloud",
        kind: "kaipu-cloud",
        webUrl: null,
        active: true,
        queuedUploads: 0,
      },
      {
        origin: STUDIO,
        name: "Studio",
        kind: "custom",
        webUrl: STUDIO,
        active: false,
        queuedUploads: 1,
      },
    ]);
  });

  it("switch saves the choice and restarts; keeping the app takes the choice back", async () => {
    const { invoke, profiles, deps } = setup();
    profiles.add(STUDIO, "Studio", { webUrl: STUDIO, cloudUploads: true });
    const active = () => new ServerProfiles({ userData, cloudUrl: CLOUD }).active.origin;

    expect(await invoke(IPC_CHANNELS.serversSwitch, CLOUD)).toBe(false);
    expect(await invoke(IPC_CHANNELS.serversSwitch, "https://unknown.example")).toBe(false);
    expect(deps.relaunch).not.toHaveBeenCalled();

    expect(await invoke(IPC_CHANNELS.serversSwitch, STUDIO)).toBe(true);
    expect(deps.relaunch).toHaveBeenCalledOnce();
    expect(active()).toBe(STUDIO);

    // The recording or export guard was answered Cancel.
    (deps.relaunch.mock.calls[0]![0] as () => void)();
    expect(active()).toBe(CLOUD);
  });

  it("remove signs out on that server only, then forgets it even if the server is gone", async () => {
    const { invoke, profiles, deps } = setup();
    profiles.add(STUDIO, "Studio", { webUrl: STUDIO, cloudUploads: true });
    const directory = profiles.profile(STUDIO)!.directory;
    deps.signOut.mockRejectedValue(new Error("offline"));

    expect(await invoke(IPC_CHANNELS.serversRemove, CLOUD)).toBe(false);
    expect(await invoke(IPC_CHANNELS.serversRemove, STUDIO)).toBe(true);

    expect(deps.signOut).toHaveBeenCalledTimes(1);
    expect(deps.signOut).toHaveBeenCalledWith(
      expect.objectContaining({ origin: STUDIO, directory }),
    );
    expect(profiles.profile(STUDIO)).toBeNull();
  });

  it("remove refuses the server a pending switch is about to start on, session and all", async () => {
    const { invoke, profiles, deps } = setup();
    profiles.add(STUDIO, "Studio", { webUrl: STUDIO, cloudUploads: true });
    await invoke(IPC_CHANNELS.serversSwitch, STUDIO);

    expect(await invoke(IPC_CHANNELS.serversRemove, STUDIO)).toBe(false);
    expect(deps.signOut).not.toHaveBeenCalled();
    expect(profiles.profile(STUDIO)).not.toBeNull();
  });

  it("switch refuses a server while it is being signed out and removed", async () => {
    const { invoke, profiles, deps } = setup();
    profiles.add(STUDIO, "Studio", { webUrl: STUDIO, cloudUploads: true });
    let signedOut = (): void => undefined;
    deps.signOut.mockImplementationOnce(
      () => new Promise<void>((resolve) => (signedOut = () => resolve())),
    );

    const removal = invoke(IPC_CHANNELS.serversRemove, STUDIO);
    expect(await invoke(IPC_CHANNELS.serversSwitch, STUDIO)).toBe(false);
    signedOut();

    expect(await removal).toBe(true);
    expect(deps.relaunch).not.toHaveBeenCalled();
  });

  it("refuses every call that is not from the main window", async () => {
    const { invoke, profiles, deps } = setup();
    profiles.add(STUDIO, "Studio", { webUrl: STUDIO, cloudUploads: true });
    const other = { id: "other" };
    const refused = { ok: false, reason: "invalid-address" };

    expect(await invoke(IPC_CHANNELS.serversList, undefined, other)).toEqual([]);
    expect(await invoke(IPC_CHANNELS.serversCheck, STUDIO, other)).toEqual(refused);
    expect(await invoke(IPC_CHANNELS.serversAdd, "b.example.com", other)).toEqual(refused);
    expect(await invoke(IPC_CHANNELS.serversSwitch, STUDIO, other)).toBe(false);
    expect(await invoke(IPC_CHANNELS.serversRemove, STUDIO, other)).toBe(false);
    expect(await invoke(IPC_CHANNELS.serversReachable, undefined, other)).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(deps.signOut).not.toHaveBeenCalled();
    expect(deps.relaunch).not.toHaveBeenCalled();
  });

  it("keeps what the active server says now for the next launch", async () => {
    const first = setup();
    first.profiles.add(STUDIO, "Studio", { webUrl: STUDIO, cloudUploads: false });
    first.profiles.setActive(STUDIO);
    const { refreshActive } = setup();

    expect(await refreshActive()).toBe(true);
    expect(new ServerProfiles({ userData, cloudUrl: CLOUD }).active.cloudUploads).toBe(true);

    // Answering without a discovery document is still there; silence is not.
    fetchMock.mockResolvedValueOnce(new Response("", { status: 404 }));
    expect(await refreshActive()).toBe(true);
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    expect(await refreshActive()).toBe(false);
  });
});
