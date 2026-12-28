import { describe, expect, it, vi } from "vitest";
import type { WireDirectoryEntry } from "../cloud/workspace-directory-client";
import type { IdentityRead } from "./identity";
import type { DirectoryOutcome } from "./directory-sync";
import { DirectoryOpener, type DirectoryOpenerDeps } from "./directory-open";

const HOME = "/Users/me";
const FOLDER = `${HOME}/Library/CloudStorage/GoogleDrive-me@work.com/My Drive/team/kaipu`;
const entry = (over: Partial<WireDirectoryEntry> = {}): WireDirectoryEntry => ({
  workspaceId: "w-1",
  name: "Work",
  color: "blue",
  initials: "WK",
  connection: {
    kind: "cloud-folder",
    provider: "google-drive",
    account: "me@work.com",
    root: "My Drive",
    folder: "team/kaipu",
  },
  seenOn: [
    {
      installationId: "i1",
      label: "Laptop 1",
      lastSeenAt: "2026-12-01T00:00:00Z",
    },
    { installationId: "i2", label: "Desk", lastSeenAt: "2026-12-02T00:00:00Z" },
  ],
  publishedAt: "",
  updatedAt: "",
  ...over,
});
const identity = (id: string): IdentityRead => ({
  kind: "ok",
  identity: { version: 1, id, name: "Work", color: "sky", createdAt: 1 },
});

function setup(
  over: Partial<DirectoryOpenerDeps> & {
    entries?: WireDirectoryEntry[];
    present?: string[];
  } = {},
) {
  const present = new Set(
    over.present ?? [`${HOME}/Library/CloudStorage/GoogleDrive-me@work.com`, FOLDER],
  );
  const registered = new Set<string>();
  const api = {
    list: vi.fn(async () => over.entries ?? [entry()]),
  };
  const removeEntry = vi.fn(async (_id: string): Promise<DirectoryOutcome> => "ok");
  const readIdentity = vi.fn(async (): Promise<IdentityRead | "timeout"> => identity("w-1"));
  const register = vi.fn(async (_folder: string) => {
    registered.add("w-1");
    return { ok: true as const, id: "w-1" };
  });
  const switchTo = vi.fn(async (_id: string) => ({ ok: true as const }));
  const pickFolder = vi.fn(async (): Promise<string | null> => "/Volumes/Backup/work");
  const deps: DirectoryOpenerDeps = {
    account: () => ({ userId: "u1", token: "tok" }),
    flagOn: () => true,
    api,
    home: HOME,
    platform: "darwin",
    exists: async (path) => present.has(path),
    isRegistered: (id) => registered.has(id),
    readOnly: () => false,
    readIdentity,
    register,
    switchTo,
    pickFolder,
    removeEntry,
    setPublished: async () => true,
    ...over,
  };
  return {
    opener: new DirectoryOpener(deps),
    api,
    readIdentity,
    register,
    switchTo,
    pickFolder,
    removeEntry,
    registered,
  };
}

describe("listForOpening", () => {
  it("sends nothing while the flag is off or signed out", async () => {
    const off = setup({ flagOn: () => false });
    expect(await off.opener.listForOpening()).toEqual({
      ok: false,
      reason: "flag-off",
    });
    const out = setup({ account: () => null });
    expect(await out.opener.listForOpening()).toEqual({
      ok: false,
      reason: "signed-out",
    });
    expect(off.api.list).not.toHaveBeenCalled();
    expect(out.api.list).not.toHaveBeenCalled();
  });
  it("one row per entry with display data, labels, alreadyHere and a verdict", async () => {
    const t = setup({
      entries: [entry(), entry({ workspaceId: "w-2", connection: { kind: "local" } })],
    });
    t.registered.add("w-2");
    const listed = await t.opener.listForOpening();
    expect(listed.ok && listed.rows).toEqual([
      expect.objectContaining({
        workspaceId: "w-1",
        name: "Work",
        initials: "WK",
        alreadyHere: false,
        verdict: "open",
        seenOn: ["Desk", "Laptop 1"],
        connection: {
          kind: "cloud-folder",
          provider: "google-drive",
          account: "me@work.com",
          folder: "team/kaipu",
        },
      }),
      expect.objectContaining({
        workspaceId: "w-2",
        alreadyHere: true,
        verdict: "choose-copy",
        connection: { kind: "local" },
      }),
    ]);
  });
  it("a failing list is reported, not thrown", async () => {
    const t = setup();
    t.api.list.mockRejectedValueOnce(new Error("net"));
    expect(await t.opener.listForOpening()).toEqual({
      ok: false,
      reason: "failed",
    });
  });
});

describe("openFromDirectory", () => {
  it("same id in the Drive folder: registers it and switches through the transaction", async () => {
    const t = setup();
    expect(await t.opener.openFromDirectory("w-1")).toEqual({ ok: true });
    expect(t.readIdentity).toHaveBeenCalledWith(FOLDER);
    expect(t.register).toHaveBeenCalledWith(FOLDER, "w-1");
    expect(t.switchTo).toHaveBeenCalledWith("w-1");
    expect(t.pickFolder).not.toHaveBeenCalled();
  });
  it("refuses a folder whose identity carries another id, registering nothing", async () => {
    const t = setup();
    t.readIdentity.mockResolvedValue(identity("other"));
    expect(await t.opener.openFromDirectory("w-1")).toEqual({
      ok: false,
      reason: "different",
    });
    expect(t.register).not.toHaveBeenCalled();
    expect(t.switchTo).not.toHaveBeenCalled();
  });
  it("refuses a folder with no identity, or an unreadable one", async () => {
    const t = setup();
    t.readIdentity.mockResolvedValueOnce({ kind: "absent" });
    expect(await t.opener.openFromDirectory("w-1")).toEqual({
      ok: false,
      reason: "not-a-workspace",
    });
    t.readIdentity.mockResolvedValueOnce({ kind: "unreadable" });
    expect(await t.opener.openFromDirectory("w-1")).toEqual({
      ok: false,
      reason: "unreadable",
    });
    expect(t.register).not.toHaveBeenCalled();
  });
  it("an identity that does not answer in time is waiting, never missing", async () => {
    const t = setup();
    t.readIdentity.mockResolvedValue("timeout");
    expect(await t.opener.openFromDirectory("w-1")).toEqual({
      ok: false,
      reason: "waiting",
    });
    expect(t.register).not.toHaveBeenCalled();
  });
  it("already registered: only switches, reads nothing", async () => {
    const t = setup();
    t.registered.add("w-1");
    expect(await t.opener.openFromDirectory("w-1")).toEqual({ ok: true });
    expect(t.readIdentity).not.toHaveBeenCalled();
    expect(t.register).not.toHaveBeenCalled();
    expect(t.switchTo).toHaveBeenCalledWith("w-1");
  });
  it("already registered: marks it published first, so the refresh adds this machine", async () => {
    const setPublished = vi.fn(async () => true);
    const t = setup({ setPublished });
    t.registered.add("w-1");
    await t.opener.openFromDirectory("w-1");
    expect(setPublished).toHaveBeenCalledWith("w-1", "u1");
    expect(setPublished.mock.invocationCallOrder[0]).toBeLessThan(
      t.switchTo.mock.invocationCallOrder[0]!,
    );
  });
  it("choose-copy: asks for a folder, then the same checks apply", async () => {
    const t = setup({ entries: [entry({ connection: { kind: "local" } })] });
    expect(await t.opener.openFromDirectory("w-1")).toEqual({ ok: true });
    expect(t.pickFolder).toHaveBeenCalledTimes(1);
    expect(t.readIdentity).toHaveBeenCalledWith("/Volumes/Backup/work");
    expect(t.register).toHaveBeenCalledWith("/Volumes/Backup/work", "w-1");
    const other = setup({
      entries: [entry({ connection: { kind: "local" } })],
    });
    other.readIdentity.mockResolvedValueOnce(identity("other"));
    expect(await other.opener.openFromDirectory("w-1")).toEqual({
      ok: false,
      reason: "different",
    });
    expect(other.register).not.toHaveBeenCalled();
  });
  it("choose-copy cancelled: nothing happens", async () => {
    const t = setup({ entries: [entry({ connection: { kind: "local" } })] });
    t.pickFolder.mockResolvedValue(null);
    expect(await t.opener.openFromDirectory("w-1")).toEqual({
      ok: false,
      reason: "cancelled",
    });
    expect(t.readIdentity).not.toHaveBeenCalled();
  });
  it("a verdict that is not open or choose-copy is not openable", async () => {
    const t = setup({ present: [] });
    expect(await t.opener.openFromDirectory("w-1")).toEqual({
      ok: false,
      reason: "not-openable",
    });
    const invalid = setup({
      entries: [
        entry({
          connection: {
            kind: "cloud-folder",
            provider: "google-drive",
            account: "../x",
            root: "My Drive",
            folder: "a",
          },
        }),
      ],
    });
    expect(await invalid.opener.openFromDirectory("w-1")).toEqual({
      ok: false,
      reason: "not-openable",
    });
    expect(t.register).not.toHaveBeenCalled();
  });
  it("an unknown id, signed out, flag off, read-only", async () => {
    expect(await setup().opener.openFromDirectory("nope")).toEqual({
      ok: false,
      reason: "unknown",
    });
    expect(await setup({ account: () => null }).opener.openFromDirectory("w-1")).toEqual({
      ok: false,
      reason: "signed-out",
    });
    expect(await setup({ flagOn: () => false }).opener.openFromDirectory("w-1")).toEqual({
      ok: false,
      reason: "flag-off",
    });
    expect(await setup({ readOnly: () => true }).opener.openFromDirectory("w-1")).toEqual({
      ok: false,
      reason: "read-only",
    });
  });
  it("a refused switch leaves it registered and says so", async () => {
    const t = setup();
    t.switchTo.mockResolvedValue({ ok: false } as never);
    expect(await t.opener.openFromDirectory("w-1")).toEqual({
      ok: false,
      reason: "switch-refused",
    });
    expect(t.register).toHaveBeenCalled();
  });
  it("marks the opened workspace as published by the signed-in user after registering", async () => {
    const setPublished = vi.fn(async () => true);
    const t = setup({ setPublished });
    await t.opener.openFromDirectory("w-1");
    expect(setPublished).toHaveBeenCalledWith("w-1", "u1");
    expect(t.register.mock.invocationCallOrder[0]).toBeLessThan(
      setPublished.mock.invocationCallOrder[0]!,
    );
    expect(setPublished.mock.invocationCallOrder[0]).toBeLessThan(
      t.switchTo.mock.invocationCallOrder[0]!,
    );
  });
  it("an account change during the checks registers and switches nothing", async () => {
    let userId: string | null = "u1";
    const t = setup({ account: () => (userId ? { userId, token: "tok" } : null) });
    t.readIdentity.mockImplementationOnce(async () => {
      userId = "u2";
      return identity("w-1");
    });
    expect(await t.opener.openFromDirectory("w-1")).toEqual({ ok: false, reason: "signed-out" });
    expect(t.register).not.toHaveBeenCalled();
    expect(t.switchTo).not.toHaveBeenCalled();
  });
  it("a sign-out during the registration records and switches nothing", async () => {
    let signedIn = true;
    const setPublished = vi.fn(async () => true);
    const t = setup({
      account: () => (signedIn ? { userId: "u1", token: "tok" } : null),
      setPublished,
    });
    t.register.mockImplementationOnce(async () => {
      signedIn = false;
      return { ok: true as const, id: "w-1" };
    });
    expect(await t.opener.openFromDirectory("w-1")).toEqual({ ok: false, reason: "signed-out" });
    expect(setPublished).not.toHaveBeenCalled();
    expect(t.switchTo).not.toHaveBeenCalled();
  });
  it("an account change while setPublished is pending does not switch workspaces", async () => {
    let userId: string | null = "u1";
    const setPublished = vi.fn(async () => {
      userId = "u2";
      return true;
    });
    const t = setup({
      account: () => (userId ? { userId, token: "tok" } : null),
      setPublished,
    });
    expect(await t.opener.openFromDirectory("w-1")).toEqual({ ok: false, reason: "signed-out" });
    expect(setPublished).toHaveBeenCalledWith("w-1", "u1");
    expect(t.switchTo).not.toHaveBeenCalled();
  });
  it("a failing cache write does not fail the open", async () => {
    const t = setup({
      setPublished: async () => {
        throw new Error("disk");
      },
    });
    expect(await t.opener.openFromDirectory("w-1")).toEqual({ ok: true });
  });
  it("releases the id after a registration that throws", async () => {
    const t = setup();
    t.register.mockRejectedValueOnce(new Error("boom"));
    expect(await t.opener.openFromDirectory("w-1")).toEqual({ ok: false, reason: "failed" });
    expect(await t.opener.openFromDirectory("w-1")).toEqual({ ok: true });
  });
  it("a registration that stalls is waiting, and the id is released", async () => {
    const t = setup({ registerMs: 5 });
    t.register.mockImplementationOnce(() => new Promise(() => undefined));
    expect(await t.opener.openFromDirectory("w-1")).toEqual({ ok: false, reason: "waiting" });
    expect(await t.opener.openFromDirectory("w-1")).toEqual({ ok: true });
  });
  it("a registration that fails is reported", async () => {
    const t = setup();
    t.register.mockResolvedValue({ ok: false } as never);
    expect(await t.opener.openFromDirectory("w-1")).toEqual({
      ok: false,
      reason: "failed",
    });
    expect(t.switchTo).not.toHaveBeenCalled();
  });
});

describe("removeFromAccount", () => {
  it("goes through the sync's serial queue, for any row", async () => {
    const t = setup();
    expect(await t.opener.removeFromAccount("w-9")).toEqual({ ok: true });
    expect(t.removeEntry).toHaveBeenCalledWith("w-9");
  });
  it("sends nothing signed out or flag off; reports a failure", async () => {
    const out = setup({ account: () => null });
    expect(await out.opener.removeFromAccount("w-1")).toEqual({
      ok: false,
      reason: "signed-out",
    });
    expect(out.removeEntry).not.toHaveBeenCalled();
    const off = setup({ flagOn: () => false });
    expect(await off.opener.removeFromAccount("w-1")).toEqual({
      ok: false,
      reason: "flag-off",
    });
    const bad = setup();
    bad.removeEntry.mockResolvedValueOnce("failed");
    expect(await bad.opener.removeFromAccount("w-1")).toEqual({
      ok: false,
      reason: "failed",
    });
    const thrown = setup();
    thrown.removeEntry.mockRejectedValueOnce(new Error("net"));
    expect(await thrown.opener.removeFromAccount("w-1")).toEqual({
      ok: false,
      reason: "failed",
    });
  });
});

describe("a malformed network entry", () => {
  const bad = (over: Record<string, unknown>): WireDirectoryEntry =>
    ({ ...entry({ workspaceId: "w-bad" }), ...over }) as WireDirectoryEntry;
  it("becomes an invalid row when it has an id, and never fails the list", async () => {
    const t = setup({
      entries: [
        entry(),
        bad({ connection: undefined }),
        bad({ workspaceId: "w-seen", seenOn: [{ label: 1 }, null] }),
        bad({ workspaceId: "w-color", color: 7, initials: null }),
      ],
    });
    const list = await t.opener.listForOpening();
    expect(list.ok).toBe(true);
    if (!list.ok) return;
    expect(list.rows.map((r) => [r.workspaceId, r.verdict])).toEqual([
      ["w-1", "open"],
      ["w-bad", "invalid"],
      ["w-seen", "open"],
      ["w-color", "invalid"],
    ]);
  });
  it("is dropped when it has no usable id", async () => {
    const t = setup({
      entries: [entry(), bad({ workspaceId: 5 }), null as unknown as WireDirectoryEntry],
    });
    const list = await t.opener.listForOpening();
    expect(list.ok && list.rows.map((r) => r.workspaceId)).toEqual(["w-1"]);
  });
  it("is never openable", async () => {
    const t = setup({ entries: [bad({ connection: undefined })] });
    expect(await t.opener.openFromDirectory("w-bad")).toEqual({
      ok: false,
      reason: "not-openable",
    });
  });
});

describe("overlapping opens", () => {
  it("refuse the second call for the same id while one runs", async () => {
    let release!: () => void;
    const t = setup();
    t.readIdentity.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve(identity("w-1"));
        }),
    );
    const first = t.opener.openFromDirectory("w-1");
    await vi.waitFor(() => expect(t.readIdentity).toHaveBeenCalled());
    expect(await t.opener.openFromDirectory("w-1")).toEqual({ ok: false, reason: "busy" });
    release();
    expect(await first).toEqual({ ok: true });
    expect(t.register).toHaveBeenCalledTimes(1);
    // The guard is released: a later call goes through (and only switches, it is registered now).
    expect(await t.opener.openFromDirectory("w-1")).toEqual({ ok: true });
    expect(t.register).toHaveBeenCalledTimes(1);
  });
  it("registers nothing when the id became registered during the checks", async () => {
    const t = setup();
    t.readIdentity.mockImplementationOnce(async () => {
      t.registered.add("w-1");
      return identity("w-1");
    });
    expect(await t.opener.openFromDirectory("w-1")).toEqual({ ok: true });
    expect(t.register).not.toHaveBeenCalled();
    expect(t.switchTo).toHaveBeenCalledWith("w-1");
  });
});
