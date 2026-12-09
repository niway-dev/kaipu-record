import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceConnection } from "@shared/types/workspaces";
import type { WireDirectoryEntry } from "../cloud/workspace-directory-client";
import { DirectorySync, type DirectoryApi, type DirectoryWorkspaces } from "./directory-sync";

const DRIVE: WorkspaceConnection = {
  provider: "google-drive",
  account: "you@company.com",
  mountKind: "file-provider",
  folder: "folder1/kaipu-assets",
  labelProvider: "google-drive",
  cloudFolderFeatures: false,
};

interface Call {
  op: string;
  id?: string;
  body?: string;
  installationId?: string;
}

function setup(
  opts: {
    signedIn?: boolean;
    flag?: boolean;
    remote?: WireDirectoryEntry[];
    patch?: (id: string) => "ok" | "gone";
    readOnly?: boolean;
  } = {},
) {
  const calls: Call[] = [];
  const state = { signedIn: opts.signedIn ?? true, flag: opts.flag ?? true, userId: "u1" };
  const rows = new Map<
    string,
    {
      id: string;
      name: string;
      color: string;
      initials?: string;
      published?: true;
      publishedBy?: string;
    }
  >([
    ["w-1", { id: "w-1", name: "Work", color: "blue", initials: "WK" }],
    ["w-2", { id: "w-2", name: "Home", color: "amber" }],
  ]);
  const connections = new Map<string, WorkspaceConnection>([["w-1", DRIVE]]);
  const workspaces: DirectoryWorkspaces = {
    readOnly: opts.readOnly ?? false,
    entries: () => [...rows.values()],
    get: (id) => rows.get(id),
    connection: (id) => connections.get(id),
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
  };
  const api: DirectoryApi = {
    list: vi.fn(async () => {
      calls.push({ op: "list" });
      // Like the server: the signed-in account's own entries, unless a test fixes the list.
      return (
        opts.remote ??
        [...rows.values()]
          .filter((r) => r.published && r.publishedBy === state.userId)
          .map((r) => ({ workspaceId: r.id, seenOn: [] }) as unknown as WireDirectoryEntry)
      );
    }),
    put: vi.fn(async (_t, id, body) => {
      calls.push({ op: "put", id, body: JSON.stringify(body) });
    }),
    patch: vi.fn(async (_t, id, body) => {
      calls.push({ op: "patch", id, body: JSON.stringify(body) });
      return opts.patch?.(id) ?? "ok";
    }),
    delete: vi.fn(async (_t, id) => {
      calls.push({ op: "delete", id });
    }),
    deleteSeenOn: vi.fn(async (_t, id, installationId) => {
      calls.push({ op: "seen-on", id, installationId });
    }),
  };
  const sync = new DirectorySync({
    account: () => (state.signedIn ? { userId: state.userId, token: "tok" } : null),
    flagOn: () => state.flag,
    installation: { id: "inst-1", label: () => "MacBook Pro · macOS" },
    workspaces,
    api,
  });
  return { sync, calls, rows, state, connections, api };
}

let t: ReturnType<typeof setup>;
beforeEach(() => {
  t = setup();
});

describe("publish and unpublish (the switch)", () => {
  it("PUTs the entry with this installation's seen-on and caches the flag", async () => {
    await expect(t.sync.publish("w-1")).resolves.toBe("ok");
    expect(t.calls).toHaveLength(1);
    const put = t.calls[0]!;
    expect(put).toMatchObject({ op: "put", id: "w-1" });
    expect(JSON.parse(put.body!)).toEqual({
      name: "Work",
      color: "blue",
      initials: "WK",
      connection: {
        kind: "cloud-folder",
        provider: "google-drive",
        account: "you@company.com",
        root: "My Drive",
        folder: "folder1/kaipu-assets",
      },
      seenOn: { installationId: "inst-1", label: "MacBook Pro · macOS" },
    });
    expect(t.rows.get("w-1")?.published).toBe(true);
    expect(t.rows.get("w-1")?.publishedBy).toBe("u1");
  });

  it("DELETEs the entry and clears the flag", async () => {
    await t.sync.publish("w-1");
    t.calls.length = 0;
    await expect(t.sync.unpublish("w-1")).resolves.toBe("ok");
    expect(t.calls).toEqual([{ op: "delete", id: "w-1" }]);
    expect(t.rows.get("w-1")?.published).toBeUndefined();
  });

  it("keeps the flag when the delete fails", async () => {
    await t.sync.publish("w-1");
    (t.api.delete as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("offline"));
    await expect(t.sync.unpublish("w-1")).resolves.toBe("failed");
    expect(t.rows.get("w-1")?.published).toBe(true);
  });

  it("a 401 from the API reads as signed out, for publish and unpublish", async () => {
    (t.api.put as ReturnType<typeof vi.fn>).mockRejectedValueOnce({ kind: "unauthorized" });
    await expect(t.sync.publish("w-1")).resolves.toBe("signed-out");
    expect(t.rows.get("w-1")?.published).toBeUndefined();
    await t.sync.publish("w-1");
    (t.api.delete as ReturnType<typeof vi.fn>).mockRejectedValueOnce({ kind: "unauthorized" });
    await expect(t.sync.unpublish("w-1")).resolves.toBe("signed-out");
    expect(t.rows.get("w-1")?.published).toBe(true);
  });

  it("does not cache the flag when the PUT fails", async () => {
    (t.api.put as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("offline"));
    await expect(t.sync.publish("w-1")).resolves.toBe("failed");
    expect(t.rows.get("w-1")?.published).toBeUndefined();
  });

  it("a failed cache write after a successful PUT still reports ok and does not throw", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const broken = setup();
    vi.spyOn(broken.sync["deps"].workspaces, "setPublished").mockRejectedValue(new Error("disk"));
    await expect(broken.sync.publish("w-1")).resolves.toBe("ok");
    await expect(broken.sync.unpublish("w-1")).resolves.toBe("ok");
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it("a queued call reads the account when it runs, not when it was queued", async () => {
    let release: () => void = () => undefined;
    const first = new Promise<void>((resolve) => (release = resolve));
    (t.api.put as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => first);
    const one = t.sync.publish("w-1");
    const two = t.sync.publish("w-2");
    t.state.signedIn = false;
    release();
    await one;
    await expect(two).resolves.toBe("signed-out");
    expect(t.rows.get("w-2")?.published).toBeUndefined();
  });

  it("a queued reconcile and workspaceRemoved read the account when they run", async () => {
    let release: () => void = () => undefined;
    const first = new Promise<void>((resolve) => (release = resolve));
    (t.api.put as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => first);
    const one = t.sync.publish("w-2");
    await vi.waitFor(() => expect(t.api.put).toHaveBeenCalledTimes(1));
    const reconcile = t.sync.reconcile();
    const removed = t.sync.workspaceRemoved("w-1", true);
    t.state.signedIn = false;
    release();
    await Promise.all([one, reconcile, removed]);
    expect(t.api.put).toHaveBeenCalledTimes(1);
    expect(t.calls).toEqual([]);
  });

  it("a queued publish or unpublish is dropped when another account signed in before it ran", async () => {
    let release: () => void = () => undefined;
    const first = new Promise<void>((resolve) => (release = resolve));
    (t.api.put as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => first);
    t.rows.get("w-2")!.published = true;
    t.rows.get("w-2")!.publishedBy = "u1";
    const one = t.sync.publish("w-1");
    await vi.waitFor(() => expect(t.api.put).toHaveBeenCalledTimes(1));
    const queuedPublish = t.sync.publish("w-1");
    const queuedUnpublish = t.sync.unpublish("w-2");
    t.state.userId = "u2";
    release();
    await one;
    await expect(queuedPublish).resolves.toBe("signed-out");
    await expect(queuedUnpublish).resolves.toBe("signed-out");
    expect(t.api.put).toHaveBeenCalledTimes(1);
    expect(t.api.delete).not.toHaveBeenCalled();
    expect(t.rows.get("w-2")).toMatchObject({ published: true, publishedBy: "u1" });
  });

  it("a workspace removed while its PUT was in flight loses this installation's seen-on line", async () => {
    let release: () => void = () => undefined;
    const first = new Promise<void>((resolve) => (release = resolve));
    (t.api.put as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => first);
    const one = t.sync.publish("w-2");
    await vi.waitFor(() => expect(t.api.put).toHaveBeenCalledTimes(1));
    t.rows.delete("w-2");
    await t.sync.workspaceRemoved("w-2", false);
    release();
    await expect(one).resolves.toBe("ok");
    expect(t.calls).toContainEqual({ op: "seen-on", id: "w-2", installationId: "inst-1" });
  });

  it("an unknown workspace sends nothing", async () => {
    await expect(t.sync.publish("nope")).resolves.toBe("unknown");
    expect(t.calls).toEqual([]);
  });
});

describe("nothing is sent when it must not be", () => {
  it("signed out: no publish, no unpublish, no refresh, no reconcile, nothing queued", async () => {
    await t.sync.publish("w-1");
    t.calls.length = 0;
    t.state.signedIn = false;
    await expect(t.sync.publish("w-2")).resolves.toBe("signed-out");
    await expect(t.sync.unpublish("w-1")).resolves.toBe("signed-out");
    await t.sync.refresh("w-1");
    await t.sync.reconcile();
    await t.sync.workspaceRemoved("w-1", true);
    expect(t.calls).toEqual([]);
    // Unpublish while signed out left the cache alone, and signing in later sends no delete.
    expect(t.rows.get("w-1")?.published).toBe(true);
    t.state.signedIn = true;
    await t.sync.reconcile();
    expect(t.calls.some((c) => c.op === "delete")).toBe(false);
  });

  it("flag off: nothing is sent whatever the call", async () => {
    await t.sync.publish("w-1");
    t.calls.length = 0;
    t.state.flag = false;
    await expect(t.sync.publish("w-2")).resolves.toBe("flag-off");
    await expect(t.sync.unpublish("w-1")).resolves.toBe("flag-off");
    await t.sync.refresh("w-1");
    await t.sync.reconcile();
    await t.sync.workspaceRemoved("w-1", true);
    expect(t.calls).toEqual([]);
  });

  it("a switch call made while the flag is off is dropped even when the flag turns on before it would run", async () => {
    let release: () => void = () => undefined;
    const first = new Promise<void>((resolve) => (release = resolve));
    (t.api.put as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => first);
    const one = t.sync.publish("w-1");
    t.state.flag = false;
    const two = t.sync.publish("w-2");
    const three = t.sync.unpublish("w-1");
    t.state.flag = true;
    release();
    await one;
    await expect(two).resolves.toBe("flag-off");
    await expect(three).resolves.toBe("flag-off");
    expect(t.api.put).toHaveBeenCalledTimes(1);
    expect(t.api.delete).not.toHaveBeenCalled();
  });

  it("switch off (never published): a refresh or a rename sends nothing", async () => {
    await t.sync.refresh("w-1");
    await t.sync.refresh("w-2");
    expect(t.calls).toEqual([]);
  });
});

describe("refresh (name, color, connection changed, or the workspace was opened)", () => {
  beforeEach(async () => {
    await t.sync.publish("w-1");
    t.calls.length = 0;
  });

  it("PATCHes the current values with this installation's seen-on, never PUTs", async () => {
    t.rows.get("w-1")!.name = "Work 2";
    await t.sync.refresh("w-1");
    expect(t.calls).toHaveLength(1);
    expect(t.calls[0]).toMatchObject({ op: "patch", id: "w-1" });
    const body = JSON.parse(t.calls[0]!.body!);
    expect(body.name).toBe("Work 2");
    expect(body.seenOn).toEqual({
      installationId: "inst-1",
      label: "MacBook Pro · macOS",
    });
    expect(t.calls.some((c) => c.op === "put")).toBe(false);
  });

  it("a 404 clears the cached flag and does not re-create the entry", async () => {
    const gone = setup({ patch: () => "gone" });
    await gone.sync.publish("w-1");
    gone.calls.length = 0;
    await gone.sync.refresh("w-1");
    expect(gone.rows.get("w-1")?.published).toBeUndefined();
    expect(gone.calls.map((c) => c.op)).toEqual(["patch"]);
    await gone.sync.refresh("w-1");
    expect(gone.calls.map((c) => c.op)).toEqual(["patch"]);
  });

  it("a failed refresh keeps the flag and does not throw", async () => {
    (t.api.patch as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("offline"));
    await expect(t.sync.refresh("w-1")).resolves.toBeUndefined();
    expect(t.rows.get("w-1")?.published).toBe(true);
  });
});

describe("reconcile at sign-in", () => {
  it("PATCHes every cached-published workspace, update-only", async () => {
    await t.sync.publish("w-1");
    await t.sync.publish("w-2");
    t.calls.length = 0;
    t.rows.get("w-2")!.color = "rose";
    await t.sync.reconcile();
    const patches = t.calls.filter((c) => c.op === "patch");
    expect(patches.map((c) => c.id).sort()).toEqual(["w-1", "w-2"]);
    expect(JSON.parse(patches.find((c) => c.id === "w-2")!.body!).color).toBe("rose");
    expect(t.calls.some((c) => c.op === "put" || c.op === "delete")).toBe(false);
  });

  it("clears the cache of a workspace whose entry is gone", async () => {
    const gone = setup({ patch: (id) => (id === "w-2" ? "gone" : "ok") });
    await gone.sync.publish("w-1");
    await gone.sync.publish("w-2");
    await gone.sync.reconcile();
    expect(gone.rows.get("w-1")?.published).toBe(true);
    expect(gone.rows.get("w-2")?.published).toBeUndefined();
  });

  it("stops sending when the account signs out or the flag turns off during the run", async () => {
    await t.sync.publish("w-1");
    await t.sync.publish("w-2");
    t.calls.length = 0;
    vi.mocked(t.api.patch).mockImplementationOnce(async (_t, id) => {
      t.calls.push({ op: "patch", id });
      t.state.signedIn = false;
      return "ok";
    });
    await t.sync.reconcile();
    expect(t.calls.filter((c) => c.op === "patch")).toHaveLength(1);

    t.state.signedIn = true;
    t.calls.length = 0;
    vi.mocked(t.api.patch).mockImplementationOnce(async (_t, id) => {
      t.calls.push({ op: "patch", id });
      t.state.flag = false;
      return "ok";
    });
    await t.sync.reconcile();
    expect(t.calls.filter((c) => c.op === "patch")).toHaveLength(1);
  });

  it("stops when another account signs in during the run, and writes nothing for it", async () => {
    await t.sync.publish("w-1");
    await t.sync.publish("w-2");
    t.calls.length = 0;
    vi.mocked(t.api.patch).mockImplementationOnce(async (_t, id) => {
      t.calls.push({ op: "patch", id });
      t.state.userId = "u2";
      return "ok";
    });
    await t.sync.reconcile();
    expect(t.calls.filter((c) => c.op === "patch")).toHaveLength(1);
    expect(t.rows.get("w-2")?.publishedBy).toBe("u1");
  });

  it("removes this installation's seen-on line from entries no longer registered here", async () => {
    const entry = (workspaceId: string, installationIds: string[]): WireDirectoryEntry => ({
      workspaceId,
      name: workspaceId,
      color: "blue",
      initials: "X",
      connection: { kind: "local" },
      seenOn: installationIds.map((installationId) => ({
        installationId,
        label: "x",
        lastSeenAt: "2026-12-01T00:00:00Z",
      })),
      publishedAt: "2026-12-01T00:00:00Z",
      updatedAt: "2026-12-01T00:00:00Z",
    });
    const r = setup({
      remote: [
        entry("w-1", ["inst-1"]),
        entry("w-gone", ["inst-1", "inst-2"]),
        entry("w-other", ["inst-2"]),
      ],
    });
    await r.sync.reconcile();
    expect(r.calls.filter((c) => c.op === "seen-on")).toEqual([
      { op: "seen-on", id: "w-gone", installationId: "inst-1" },
    ]);
    // The entry itself stays.
    expect(r.calls.some((c) => c.op === "delete")).toBe(false);
  });

  it("removes no seen-on line while the registry is a read-only fallback", async () => {
    const r = setup({
      readOnly: true,
      remote: [
        {
          workspaceId: "w-gone",
          name: "w-gone",
          color: "blue",
          initials: "X",
          connection: { kind: "local" },
          seenOn: [{ installationId: "inst-1", label: "x", lastSeenAt: "2026-12-01T00:00:00Z" }],
          publishedAt: "2026-12-01T00:00:00Z",
          updatedAt: "2026-12-01T00:00:00Z",
        },
      ],
    });
    await r.sync.reconcile();
    expect(r.calls.some((c) => c.op === "seen-on")).toBe(false);
  });
});

describe("the cached flag belongs to the account that published", () => {
  it("another account's refresh, reconcile and 404 leave the first account's flags alone", async () => {
    const gone = setup({ patch: () => "gone" });
    await gone.sync.publish("w-1");
    gone.state.userId = "u2";
    gone.calls.length = 0;
    await gone.sync.refresh("w-1");
    await gone.sync.reconcile();
    expect(gone.calls.some((c) => c.op === "patch")).toBe(false);
    expect(gone.rows.get("w-1")).toMatchObject({ published: true, publishedBy: "u1" });
    gone.state.userId = "u1";
    await gone.sync.refresh("w-1");
    expect(gone.rows.get("w-1")?.published).toBeUndefined();
  });
});

describe("reconcile rebuilds the cache from the account's own entries", () => {
  it("restores a cache another account overwrote, without any PUT", async () => {
    const s = setup({ remote: [{ workspaceId: "w-1" } as unknown as WireDirectoryEntry] });
    s.rows.get("w-1")!.published = true;
    s.rows.get("w-1")!.publishedBy = "u2";
    await s.sync.reconcile();
    expect(s.rows.get("w-1")).toMatchObject({ published: true, publishedBy: "u1" });
    expect(s.api.put).not.toHaveBeenCalled();
    expect(s.calls.some((c) => c.op === "patch" && c.id === "w-1")).toBe(true);
    await s.sync.refresh("w-1");
    expect(s.calls.filter((c) => c.op === "patch" && c.id === "w-1")).toHaveLength(2);
  });

  it("treats a workspace missing from the list as not published for this account", async () => {
    const s = setup({ remote: [] });
    s.rows.get("w-2")!.published = true;
    s.rows.get("w-2")!.publishedBy = "u1";
    await s.sync.reconcile();
    expect(s.rows.get("w-2")?.published).toBeUndefined();
    expect(s.calls.some((c) => c.op === "patch")).toBe(false);
  });

  it("keeps the cache when the list cannot be read", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const s = setup();
    s.rows.get("w-2")!.published = true;
    s.rows.get("w-2")!.publishedBy = "u1";
    (s.api.list as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("down"));
    await s.sync.reconcile();
    expect(s.rows.get("w-2")?.published).toBe(true);
    error.mockRestore();
  });
});

describe("a workspace removed from this machine's list", () => {
  it("removes this installation's seen-on line and keeps the entry", async () => {
    await t.sync.workspaceRemoved("w-1", true);
    expect(t.calls).toEqual([{ op: "seen-on", id: "w-1", installationId: "inst-1" }]);
  });

  it("sends nothing for a workspace that was not published", async () => {
    await t.sync.workspaceRemoved("w-2", false);
    expect(t.calls).toEqual([]);
  });
});

describe("workspace deleted with Also remove it from your other machines", () => {
  it("DELETEs the entry of a published workspace while signed in", async () => {
    await t.sync.publish("w-1");
    t.calls.length = 0;
    await expect(t.sync.removeEntry("w-1")).resolves.toBe("ok");
    expect(t.calls).toEqual([{ op: "delete", id: "w-1" }]);
  });
});

describe("no absolute path in any payload", () => {
  const PATH = /\/Users\/|\/Library\/|CloudStorage|\/home\/|\/Volumes\/|[A-Z]:\\/;

  it("holds for a cloud-folder and a local workspace, on publish, refresh and reconcile", async () => {
    // The connection model carries the folder relative to the provider root; even a hostile
    // absolute folder must not be serialized.
    t.connections.set("w-1", {
      ...DRIVE,
      folder: "/Users/me/Library/CloudStorage/GoogleDrive-x",
    });
    await t.sync.publish("w-1");
    await t.sync.publish("w-2");
    await t.sync.refresh("w-1");
    await t.sync.refresh("w-2");
    await t.sync.reconcile();
    const bodies = t.calls.filter((c) => c.body).map((c) => c.body!);
    expect(bodies.length).toBeGreaterThanOrEqual(6);
    for (const body of bodies) expect(body).not.toMatch(PATH);
    const clean = setup();
    await clean.sync.publish("w-1");
    expect(clean.calls[0]!.body).toContain('"folder":"folder1/kaipu-assets"');
    expect(clean.calls[0]!.body).not.toMatch(PATH);
  });
});
