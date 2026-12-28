import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { connectionEntries, connectionOfPath, reconcileConnections } from "./connections";
import { writeIdentity } from "./identity";
import { parseWorkspacesKey, WorkspaceRegistry } from "./registry";

const home = "/Users/test";
const drive = `${home}/Library/CloudStorage/GoogleDrive-person@example.com`;

describe("per-Mac workspace connections", () => {
  it("uses My Drive as the relative root and never stores an absolute root", () => {
    expect(connectionOfPath(`${drive}/My Drive/folder/assets`, home)).toEqual({
      provider: "google-drive",
      account: "person@example.com",
      mountKind: "file-provider",
      folder: "folder/assets",
      labelProvider: "google-drive",
      cloudFolderFeatures: false,
    });
  });
  it("keeps unverified Shared drives and OneDrive neutral", () => {
    expect(connectionOfPath(`${drive}/Shared drives/Team/assets`, home)?.labelProvider).toBe(
      "cloud-provider",
    );
    expect(
      connectionOfPath(`${home}/Library/CloudStorage/OneDrive-Personal/assets`, home)
        ?.labelProvider,
    ).toBe("cloud-provider");
  });
  it("recognizes only the fixed iCloud Drive root as the named provider", () => {
    expect(
      connectionOfPath(`${home}/Library/Mobile Documents/com~apple~CloudDocs/assets`, home)?.folder,
    ).toBe("assets");
    expect(connectionOfPath(`${home}/Documents/assets`, home)).toBeNull();
  });
  it("retains the switch across restart but disables stale and orphan records", () => {
    const path = `${drive}/My Drive/assets`;
    const connection = { ...connectionOfPath(path, home)!, cloudFolderFeatures: true };
    expect(reconcileConnections({ a: connection }, [{ id: "a", path }], home).a).toEqual(
      connection,
    );
    expect(
      reconcileConnections({ a: connection }, [{ id: "a", path: `${drive}/My Drive/other` }], home)
        .a?.cloudFolderFeatures,
    ).toBe(false);
    expect(reconcileConnections({ a: connection }, [], home)).toEqual({});
    expect(reconcileConnections({ a: connection }, [{ id: "a", path: "/local" }], home)).toEqual(
      {},
    );
  });
  it("clears opt-in when an older build changes to a different generic mount with the same relative folder", () => {
    const first = `${home}/Library/CloudStorage/Dropbox-Personal/assets`;
    const second = `${home}/Library/CloudStorage/Box-Work/assets`;
    const old = { ...connectionOfPath(first, home)!, cloudFolderFeatures: true };
    expect(
      reconcileConnections({ a: old }, [{ id: "a", path: second }], home).a?.cloudFolderFeatures,
    ).toBe(false);
  });

  it("rejects misleading path prefixes and normalizes dot segments", () => {
    expect(connectionOfPath(`${drive}/My Drive/../../../../../../tmp`, home)).toBeNull();
    expect(connectionOfPath(`${drive}/My DriveBackup/assets`, home)?.labelProvider).toBe(
      "cloud-provider",
    );
  });

  it("keeps the stored opt-in when an alias fails to resolve", () => {
    const path = `${drive}/My Drive/assets`;
    const stored = { ...connectionOfPath(path, home)!, cloudFolderFeatures: true };
    expect(
      reconcileConnections(
        { a: stored },
        [{ id: "a", path: `${home}/Kaipu`, resolved: false }],
        home,
      ).a,
    ).toEqual(stored);
  });
});

it("round-trips outside rebuilt old entries and reconciles older-build path changes (AC7, AC20, AC23)", async () => {
  const root = await mkdtemp(join(tmpdir(), "kaipu-connections-"));
  try {
    const path = join(root, "Library/CloudStorage/GoogleDrive-me/My Drive/assets");
    await mkdir(path, { recursive: true });
    const file = join(root, "preferences.json");
    const env = {
      home: root,
      preferencesFile: file,
      defaultDirectory: path,
      newId: () => "0192f0c4-0000-7000-8000-000000000001",
    };
    let reg = await WorkspaceRegistry.open(env);
    const id = reg.active().id;
    expect(await reg.setCloudFolderFeatures(id, true)).toBe("ok");
    const stored = JSON.parse(await readFile(file, "utf8"));
    expect(stored.workspaces.entries[0].connection).toBeUndefined();
    // Older parseEntry reconstructs known fields, then spreads the top-level file on write.
    stored.workspaces = parseWorkspacesKey(stored.workspaces);
    await writeFile(file, JSON.stringify(stored));
    reg = await WorkspaceRegistry.open(env);
    expect(reg.connection(id)?.cloudFolderFeatures).toBe(true);
    const alias = join(root, "alias");
    await symlink(path, alias);
    const downgraded = JSON.parse(await readFile(file, "utf8"));
    downgraded.vaultDirectory = alias;
    await writeFile(file, JSON.stringify(downgraded));
    reg = await WorkspaceRegistry.open(env);
    expect(reg.active().path).toBe(alias);
    expect(reg.connection(id)?.cloudFolderFeatures).toBe(true);
    expect(await reg.setCloudFolderFeatures(id, false)).toBe("ok");
    expect(await reg.setCloudFolderFeatures(id, true)).toBe("ok");
    reg = await WorkspaceRegistry.open(env);
    expect(reg.connection(id)?.cloudFolderFeatures).toBe(true);
    const local = join(root, "local");
    await mkdir(local);
    await writeIdentity(local, {
      version: 1,
      id,
      name: "Default workspace",
      color: "rose",
      createdAt: 0,
    });
    const identityBefore = await readFile(join(local, ".kaipu/workspace/identity.json"), "utf8");
    expect((await reg.relocate(id, local)).ok).toBe(true);
    expect(reg.connection(id)).toBeUndefined();
    expect(await readFile(join(local, ".kaipu/workspace/identity.json"), "utf8")).toBe(
      identityBefore,
    );
    // An old build changes its registry path and leaves the separate key untouched.
    const stale = JSON.parse(await readFile(file, "utf8"));
    stale.workspaceConnections[id] = stored.workspaceConnections[id];
    await writeFile(file, JSON.stringify(stale));
    reg = await WorkspaceRegistry.open(env);
    expect(reg.connection(id)).toBeUndefined();
    expect(JSON.parse(await readFile(file, "utf8")).workspaceConnections).toEqual({});
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("keeps a symlinked workspace's stored opt-in when realpath fails at launch and on later persist", async () => {
  const root = await mkdtemp(join(tmpdir(), "kaipu-unresolved-alias-"));
  try {
    const target = join(root, "Library/CloudStorage/GoogleDrive-me/My Drive/assets");
    await mkdir(target, { recursive: true });
    const alias = join(root, "Kaipu");
    await symlink(target, alias);
    const file = join(root, "preferences.json");
    const env = {
      home: root,
      preferencesFile: file,
      defaultDirectory: alias,
      newId: () => "0192f0c4-0000-7000-8000-000000000001",
    };
    let reg = await WorkspaceRegistry.open(env);
    const id = reg.active().id;
    expect(await reg.setCloudFolderFeatures(id, true)).toBe("ok");
    // Simulate the mount going offline: the symlink target disappears so realpath rejects.
    await rm(target, { recursive: true, force: true });
    reg = await WorkspaceRegistry.open(env);
    expect(reg.connection(id)?.cloudFolderFeatures).toBe(true);
    // A subsequent persist (e.g. dismissing the hint) must not erase the saved opt-in either.
    await reg.dismissHint();
    expect(reg.connection(id)?.cloudFolderFeatures).toBe(true);
    const saved = JSON.parse(await readFile(file, "utf8"));
    expect(saved.workspaceConnections[id]?.cloudFolderFeatures).toBe(true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("rolls back this.connections when preferences.json cannot be written", async () => {
  const root = await mkdtemp(join(tmpdir(), "kaipu-conn-rollback-"));
  const prefsDir = join(root, "prefs");
  try {
    await mkdir(prefsDir, { recursive: true });
    const path = join(root, "Library/CloudStorage/GoogleDrive-me/My Drive/assets");
    await mkdir(path, { recursive: true });
    const file = join(prefsDir, "preferences.json");
    const reg = await WorkspaceRegistry.open({
      home: root,
      preferencesFile: file,
      defaultDirectory: path,
      newId: () => "0192f0c4-0000-7000-8000-000000000001",
    });
    const id = reg.active().id;
    expect(reg.connection(id)?.cloudFolderFeatures).toBe(false);
    // Corrupt preferences.json on disk so persist refuses to write and update rolls back.
    await writeFile(file, "{not-valid-json");
    expect(await reg.setCloudFolderFeatures(id, true)).toBe("not-writable");
    expect(reg.connection(id)?.cloudFolderFeatures).toBe(false);
    expect(await reg.setCloudFolderFeatures("missing-id", true)).toBe("unknown");
    await chmod(prefsDir, 0o755);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("returns read-only from setCloudFolderFeatures on a read-only registry", async () => {
  const root = await mkdtemp(join(tmpdir(), "kaipu-conn-ro-"));
  try {
    const file = join(root, "preferences.json");
    await writeFile(file, "{corrupt");
    const reg = await WorkspaceRegistry.open({
      home: root,
      preferencesFile: file,
      defaultDirectory: join(root, "default"),
      newId: () => "0192f0c4-0000-7000-8000-000000000001",
    });
    expect(reg.readOnly).toBe(true);
    expect(await reg.setCloudFolderFeatures(reg.active().id, true)).toBe("read-only");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("does not mark a missing alias as a successful resolution", async () => {
  const [entry] = await connectionEntries([{ id: "a", path: "/nonexistent-kaipu-alias" }]);
  expect(entry?.resolved).toBe(false);
});

it("classifies the canonical target even when an alias itself looks like a provider path", async () => {
  const root = await mkdtemp(join(tmpdir(), "kaipu-root-alias-"));
  try {
    const local = join(root, "local");
    const parent = join(root, "Library/CloudStorage/GoogleDrive-me/My Drive");
    await mkdir(local);
    await mkdir(parent, { recursive: true });
    const alias = join(parent, "assets");
    await symlink(local, alias);
    const entries = await connectionEntries([{ id: "a", path: alias }], root);
    expect(reconcileConnections({}, entries, root)).toEqual({});
    const reg = await WorkspaceRegistry.open({
      home: root,
      preferencesFile: join(root, "prefs.json"),
      defaultDirectory: alias,
      newId: () => "0192f0c4-0000-7000-8000-000000000001",
    });
    expect(reg.connection(reg.active().id)).toBeUndefined();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("does not retain consent across legacy and File Provider mounts with the same name", () => {
  const first = `${home}/Dropbox/assets`;
  const second = `${home}/Library/CloudStorage/Dropbox/assets`;
  const old = { ...connectionOfPath(first, home)!, cloudFolderFeatures: true };
  expect(
    reconcileConnections({ a: old }, [{ id: "a", path: second }], home).a?.cloudFolderFeatures,
  ).toBe(false);
});
