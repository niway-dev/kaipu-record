import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceConnection } from "@shared/types/workspaces";

const handlers = new Map<string, (...args: unknown[]) => unknown>();
vi.mock("electron", () => ({
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn),
  },
}));

const { registerWorkspaceDirectory } = await import("./directory-host");

interface Row {
  id: string;
  name: string;
  color: string;
  initials?: string;
  published?: true;
  publishedBy?: string;
}

let dir: string;
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(async () => {
  handlers.clear();
  dir = await mkdtemp(join(tmpdir(), "kaipu-dir-host-"));
  fetchMock = vi.fn(async () => new Response(JSON.stringify({ data: {}, error: null })));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(dir, { recursive: true, force: true });
});

async function setup(
  opts: {
    signedIn?: boolean;
    connection?: WorkspaceConnection;
    readOnly?: boolean;
    opening?: Partial<Parameters<typeof registerWorkspaceDirectory>[0]["opening"]>;
  } = {},
) {
  const account = { current: opts.signedIn === false ? null : { userId: "u1", token: "tok" } };
  const listeners: ((userId: string | null) => void)[] = [];
  const rows = new Map<string, Row>([
    ["w-1", { id: "w-1", name: "Work", color: "blue", initials: "WK" }],
    ["w-2", { id: "w-2", name: "Home", color: "amber", published: true, publishedBy: "u1" }],
  ]);
  const broadcast = vi.fn(async () => undefined);
  const host = await registerWorkspaceDirectory({
    auth: {
      getCurrentAccount: () => account.current,
      onAccountChanged: (l) => {
        listeners.push(l);
        return () => undefined;
      },
    },
    serverUrl: "http://srv",
    installationFile: join(dir, "installation.json"),
    installationSource: { platform: "linux", macModel: () => null },
    workspaces: {
      readOnly: opts.readOnly ?? false,
      entries: () => [...rows.values()],
      get: (id) => rows.get(id),
      connection: () => opts.connection,
      setPublished: async (id, published, userId) => {
        const row = rows.get(id);
        if (!row) return false;
        if (published) {
          row.published = true;
          row.publishedBy = userId;
        } else {
          delete row.published;
          delete row.publishedBy;
        }
        return true;
      },
    },
    broadcastState: broadcast,
    opening: {
      readIdentity: async () => ({ kind: "absent" }),
      register: async () => ({ ok: false }),
      switchTo: async () => ({ ok: true }),
      pickFolder: async () => null,
      ...opts.opening,
    },
  });
  const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args);
  return { host, account, listeners, rows, broadcast, call };
}

const sent = () =>
  fetchMock.mock.calls.map(([url, init]) => `${(init as RequestInit).method} ${url}`);

describe("workspace directory host", () => {
  it("at launch, flag on and a stored sign-in: one PATCH for the published workspace, no PUT", async () => {
    const t = await setup();
    await t.call("workspace-directory:set-flag", true);
    // Turning the flag on starts one reconcile; this waits for it behind the same queue.
    await vi.waitFor(() => expect(sent().some((c) => c.startsWith("PATCH"))).toBe(true));
    const writes = sent().filter((call) => !call.startsWith("GET"));
    expect(writes).toEqual(["PATCH http://srv/api/v1/workspace-directory/w-2"]);
  });

  it("a reconcile that clears a published flag re-lists the registry in every window", async () => {
    fetchMock.mockImplementation(async (_url: unknown, init?: RequestInit) =>
      init?.method === "PATCH"
        ? new Response("{}", { status: 404 })
        : new Response(
            JSON.stringify({
              data: { entries: [{ workspaceId: "w-2", name: "Home", seenOn: [] }] },
              error: null,
            }),
          ),
    );
    const t = await setup();
    await t.call("workspace-directory:set-flag", true);
    await vi.waitFor(() => expect(t.rows.get("w-2")?.published).toBeUndefined());
    expect(t.broadcast).toHaveBeenCalled();
  });

  it("hearing true again (another window mounting) does not run a second reconcile", async () => {
    const t = await setup();
    await t.call("workspace-directory:set-flag", true);
    await vi.waitFor(() => expect(sent().some((c) => c.startsWith("GET"))).toBe(true));
    await t.host.sync.reconcile();
    const before = sent().length;
    await t.call("workspace-directory:set-flag", true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(sent()).toHaveLength(before);
  });

  it("hearing false twice is a no-op, and true after it reconciles again", async () => {
    const t = await setup();
    await t.call("workspace-directory:set-flag", true);
    await vi.waitFor(() => expect(sent().some((c) => c.startsWith("GET"))).toBe(true));
    await t.host.sync.reconcile();
    await t.call("workspace-directory:set-flag", false);
    await t.call("workspace-directory:set-flag", false);
    const before = sent().length;
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(sent()).toHaveLength(before);
    const lists = () => sent().filter((c) => c.startsWith("GET")).length;
    const listsBefore = lists();
    await t.call("workspace-directory:set-flag", true);
    await vi.waitFor(() => expect(lists()).toBe(listsBefore + 1));
  });

  it("a read-only registry refuses publish before anything is sent", async () => {
    const t = await setup({ readOnly: true });
    await t.call("workspace-directory:set-flag", true);
    await vi.waitFor(() => expect(sent().some((c) => c.startsWith("GET"))).toBe(true));
    await t.host.sync.reconcile();
    const before = sent().length;
    await expect(t.call("workspace-directory:publish", "w-1")).resolves.toEqual({
      ok: false,
      reason: "read-only",
    });
    expect(sent()).toHaveLength(before);
  });

  it("a non-string id is refused as unknown, for publish and unpublish", async () => {
    const t = await setup();
    await t.call("workspace-directory:set-flag", true);
    await vi.waitFor(() => expect(sent().some((c) => c.startsWith("GET"))).toBe(true));
    await t.host.sync.reconcile();
    const before = sent().length;
    for (const id of [undefined, 7, { id: "w-1" }]) {
      await expect(t.call("workspace-directory:publish", id)).resolves.toEqual({
        ok: false,
        reason: "unknown",
      });
      await expect(t.call("workspace-directory:unpublish", id)).resolves.toEqual({
        ok: false,
        reason: "unknown",
      });
    }
    expect(sent()).toHaveLength(before);
  });

  it("only a literal true turns the flag on", async () => {
    const t = await setup();
    for (const value of ["true", 1, undefined, null]) {
      await t.call("workspace-directory:set-flag", value);
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(fetchMock).not.toHaveBeenCalled();
    await expect(t.call("workspace-directory:publish", "w-1")).resolves.toEqual({
      ok: false,
      reason: "flag-off",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("at launch, flag on but signed out: nothing is sent", async () => {
    const t = await setup({ signedIn: false });
    await t.call("workspace-directory:set-flag", true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends nothing while the flag is off, at publish, refresh or sign-in", async () => {
    const t = await setup();
    expect(await t.call("workspace-directory:publish", "w-1")).toEqual({
      ok: false,
      reason: "flag-off",
    });
    await t.host.sync.refresh("w-2");
    t.listeners.forEach((l) => l("u1"));
    await t.host.sync.reconcile();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends nothing signed out and queues nothing", async () => {
    const t = await setup({ signedIn: false });
    await t.call("workspace-directory:set-flag", true);
    expect(await t.call("workspace-directory:publish", "w-1")).toEqual({
      ok: false,
      reason: "signed-out",
    });
    expect(await t.call("workspace-directory:unpublish", "w-2")).toEqual({
      ok: false,
      reason: "signed-out",
    });
    await t.host.sync.refresh("w-2");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(t.rows.get("w-2")!.published).toBe(true);
  });

  it("publish PUTs with this installation's seenOn and re-lists; unpublish DELETEs", async () => {
    const t = await setup();
    await t.call("workspace-directory:set-flag", true);
    await t.host.sync.reconcile();
    fetchMock.mockClear();
    expect(await t.call("workspace-directory:publish", "w-1")).toEqual({ ok: true });
    expect(sent()).toEqual(["PUT http://srv/api/v1/workspace-directory/w-1"]);
    const body = JSON.parse((fetchMock.mock.calls[0]![1] as RequestInit).body as string);
    expect(body.seenOn).toEqual({
      installationId: expect.stringMatching(/^[A-Za-z0-9_-]{8,64}$/),
      label: "Linux PC",
    });
    expect(t.rows.get("w-1")!.published).toBe(true);
    expect(t.broadcast).toHaveBeenCalledTimes(1);
    expect(await t.call("workspace-directory:unpublish", "w-1")).toEqual({ ok: true });
    expect(sent()[1]).toBe("DELETE http://srv/api/v1/workspace-directory/w-1");
    expect(t.rows.get("w-1")!.published).toBeUndefined();
  });

  it("a refresh is a PATCH, never a PUT, and a 404 clears the cache", async () => {
    const t = await setup();
    await t.call("workspace-directory:set-flag", true);
    await t.host.sync.reconcile();
    fetchMock.mockClear();
    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 404 }));
    await t.host.sync.refresh("w-2");
    expect(sent()).toEqual(["PATCH http://srv/api/v1/workspace-directory/w-2"]);
    expect(t.rows.get("w-2")!.published).toBeUndefined();
    await t.host.sync.refresh("w-1");
    expect(sent()).toHaveLength(1);
  });

  it("Remove from list deletes only this installation's seenOn line", async () => {
    const t = await setup();
    await t.call("workspace-directory:set-flag", true);
    await t.host.sync.reconcile();
    fetchMock.mockClear();
    await t.host.sync.workspaceRemoved("w-2", true);
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toMatch(
      /^DELETE http:\/\/srv\/api\/v1\/workspace-directory\/w-2\/seen-on\/[A-Za-z0-9_-]{8,64}$/,
    );
  });

  it("sign-in reconciles by PATCH (not PUT) for cached-published workspaces", async () => {
    const t = await setup();
    await t.call("workspace-directory:set-flag", true);
    await t.host.sync.reconcile();
    fetchMock.mockClear();
    t.listeners.forEach((l) => l("u1"));
    await vi.waitFor(() =>
      expect(sent()).toContain("PATCH http://srv/api/v1/workspace-directory/w-2"),
    );
    expect(sent().some((s) => s.startsWith("PUT"))).toBe(false);
  });

  it("never puts an absolute path in a payload", async () => {
    const t = await setup({
      connection: {
        provider: "google-drive",
        account: "a@b.c",
        folder: "/Users/me/Library/CloudStorage/x",
        labelProvider: "google-drive",
        cloudFolderFeatures: false,
      },
    });
    await t.call("workspace-directory:set-flag", true);
    await t.host.sync.reconcile();
    fetchMock.mockClear();
    await t.call("workspace-directory:publish", "w-1");
    const payload = (fetchMock.mock.calls[0]![1] as RequestInit).body as string;
    expect(payload).not.toContain("/Users");
    expect(JSON.parse(payload).connection).toEqual({ kind: "local" });
  });

  it("keeps the installation label across a rename; empty goes back to the default", async () => {
    const t = await setup();
    expect(await t.call("workspace-directory:get-label")).toBe("Linux PC");
    expect(await t.call("workspace-directory:set-label", "Studio Mac")).toBe("Studio Mac");
    expect(await t.call("workspace-directory:set-label", "")).toBe("Linux PC");
  });
});

describe("opening handlers", () => {
  const remoteEntry = {
    workspaceId: "w-3",
    name: "Remote",
    color: "rose",
    initials: "RM",
    connection: { kind: "local" },
    seenOn: [],
    publishedAt: "",
    updatedAt: "",
  };
  const listing = () =>
    fetchMock.mockImplementation(
      async (_url: unknown, init: RequestInit) =>
        new Response(
          JSON.stringify({
            data: init.method === "GET" ? { entries: [remoteEntry] } : {},
            error: null,
          }),
        ),
    );

  it("answers flag-off and signed-out without asking the network", async () => {
    const off = await setup();
    expect(await off.call("workspace-directory:list-for-opening")).toEqual({
      ok: false,
      reason: "flag-off",
    });
    expect(await off.call("workspace-directory:open", "w-3")).toEqual({
      ok: false,
      reason: "flag-off",
    });
    expect(await off.call("workspace-directory:remove-from-account", "w-3")).toEqual({
      ok: false,
      reason: "flag-off",
    });
    const out = await setup({ signedIn: false });
    await out.call("workspace-directory:set-flag", true);
    expect(await out.call("workspace-directory:list-for-opening")).toEqual({
      ok: false,
      reason: "signed-out",
    });
    expect(await out.call("workspace-directory:open", "w-3")).toEqual({
      ok: false,
      reason: "signed-out",
    });
    expect(await out.call("workspace-directory:remove-from-account", "w-3")).toEqual({
      ok: false,
      reason: "signed-out",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses a non-string id without reaching the opener", async () => {
    const t = await setup();
    await t.call("workspace-directory:set-flag", true);
    await t.host.sync.reconcile();
    fetchMock.mockClear();
    expect(await t.call("workspace-directory:open", 7)).toEqual({ ok: false, reason: "unknown" });
    expect(await t.call("workspace-directory:remove-from-account", {})).toEqual({
      ok: false,
      reason: "failed",
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(t.broadcast).not.toHaveBeenCalled();
  });

  it("flag on: lists, and removal goes through the queue and broadcasts", async () => {
    listing();
    const t = await setup();
    await t.call("workspace-directory:set-flag", true);
    await t.host.sync.reconcile();
    const listed = (await t.call("workspace-directory:list-for-opening")) as {
      ok: boolean;
      rows: { workspaceId: string }[];
    };
    expect(listed.ok && listed.rows.map((r) => r.workspaceId)).toEqual(["w-3"]);
    fetchMock.mockClear();
    t.broadcast.mockClear();
    expect(await t.call("workspace-directory:remove-from-account", "w-3")).toEqual({ ok: true });
    expect(sent()).toEqual(["DELETE http://srv/api/v1/workspace-directory/w-3"]);
    expect(t.broadcast).toHaveBeenCalledTimes(1);
  });

  it("open from the directory caches the entry as published, then one PATCH carries this installation's seenOn, no PUT", async () => {
    listing();
    const holder: { rows?: Map<string, Row>; refresh?: (id: string) => Promise<void> } = {};
    const t = await setup({
      opening: {
        pickFolder: async () => "/x/copy",
        readIdentity: async () => ({
          kind: "ok",
          identity: { version: 1, id: "w-3", name: "Remote", color: "rose", createdAt: 1 },
        }),
        register: async () => {
          holder.rows!.set("w-3", { id: "w-3", name: "Remote", color: "rose" });
          return { ok: true, id: "w-3" };
        },
        // The real switch transaction ends in `refreshDirectory(active)`.
        switchTo: async (id) => {
          await holder.refresh!(id);
          return { ok: true };
        },
      },
    });
    holder.rows = t.rows;
    holder.refresh = (id) => t.host.sync.refresh(id);
    await t.call("workspace-directory:set-flag", true);
    await t.host.sync.reconcile();
    fetchMock.mockClear();

    expect(await t.call("workspace-directory:open", "w-3")).toEqual({ ok: true });

    expect(t.rows.get("w-3")).toMatchObject({ published: true, publishedBy: "u1" });
    expect(sent().filter((c) => !c.startsWith("GET"))).toEqual([
      "PATCH http://srv/api/v1/workspace-directory/w-3",
    ]);
    const patch = fetchMock.mock.calls.find(
      ([, init]) => (init as RequestInit).method === "PATCH",
    )!;
    expect(JSON.parse((patch[1] as RequestInit).body as string).seenOn).toEqual({
      installationId: expect.stringMatching(/^[A-Za-z0-9_-]{8,64}$/),
      label: "Linux PC",
    });
  });

  it("a refused open still broadcasts: the folder may be registered already", async () => {
    listing();
    const t = await setup({
      opening: {
        pickFolder: async () => "/x/copy",
        readIdentity: async () => ({
          kind: "ok",
          identity: { version: 1, id: "w-3", name: "Remote", color: "rose", createdAt: 1 },
        }),
        register: async () => ({ ok: true, id: "w-3" }),
        switchTo: async () => ({ ok: false }),
      },
    });
    await t.call("workspace-directory:set-flag", true);
    await t.host.sync.reconcile();
    t.broadcast.mockClear();

    expect(await t.call("workspace-directory:open", "w-3")).toEqual({
      ok: false,
      reason: "switch-refused",
    });
    expect(t.broadcast).toHaveBeenCalledTimes(1);
  });

  it("an open or removal answers while the state broadcast is still pending", async () => {
    listing();
    const t = await setup({
      opening: {
        pickFolder: async () => "/x/copy",
        readIdentity: async () => ({
          kind: "ok",
          identity: { version: 1, id: "w-3", name: "Remote", color: "rose", createdAt: 1 },
        }),
        register: async () => ({ ok: true, id: "w-3" }),
      },
    });
    await t.call("workspace-directory:set-flag", true);
    await t.host.sync.reconcile();
    t.broadcast.mockClear();
    t.broadcast.mockImplementation(() => new Promise<undefined>(() => {}));

    expect(await t.call("workspace-directory:open", "w-3")).toEqual({ ok: true });
    expect(await t.call("workspace-directory:remove-from-account", "w-3")).toEqual({ ok: true });
    expect(t.broadcast).toHaveBeenCalledTimes(2);
  });

  it("a broadcast that rejects does not change the open or remove result", async () => {
    listing();
    const t = await setup({
      opening: {
        pickFolder: async () => "/x/copy",
        readIdentity: async () => ({
          kind: "ok",
          identity: { version: 1, id: "w-3", name: "Remote", color: "rose", createdAt: 1 },
        }),
        register: async () => ({ ok: true, id: "w-3" }),
      },
    });
    await t.call("workspace-directory:set-flag", true);
    await t.host.sync.reconcile();
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    t.broadcast.mockRejectedValue(new Error("list failed"));

    expect(await t.call("workspace-directory:open", "w-3")).toEqual({ ok: true });
    expect(await t.call("workspace-directory:remove-from-account", "w-3")).toEqual({ ok: true });
    error.mockRestore();
  });
});
