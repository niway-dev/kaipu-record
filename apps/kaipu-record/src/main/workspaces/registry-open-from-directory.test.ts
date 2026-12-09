import { afterEach, beforeEach, expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IDENTITY_FILE, readIdentity, writeIdentity } from "./identity";
import { withLock } from "../library/atomic-write";
import { WorkspaceRegistry } from "./registry";

/** Opening from the account directory registers a folder with the id already in it, and writes nothing. */

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "kaipu-open-from-directory-"));
  await mkdir(join(root, "userData"), { recursive: true });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

it("registers a folder under its identity id without touching the folder", async () => {
  const registry = await WorkspaceRegistry.open({
    preferencesFile: join(root, "userData", "preferences.json"),
    defaultDirectory: join(root, "Default"),
    newId: () => "minted-should-not-be-used",
  });
  const folder = join(root, "Drive copy");
  await mkdir(folder);
  await writeIdentity(folder, {
    version: 1,
    id: "0192f0c4-aaaa-7000-8000-000000000001",
    name: "Work",
    color: "sky",
    createdAt: 5,
  });
  const before = await readFile(join(folder, IDENTITY_FILE), "utf-8");
  const mtime = (await stat(join(folder, IDENTITY_FILE))).mtimeMs;
  const entries = await readdir(root, { recursive: true });

  const added = await registry.add(folder, { adoptId: "0192f0c4-aaaa-7000-8000-000000000001" });

  expect(added.ok && added.entry.id).toBe("0192f0c4-aaaa-7000-8000-000000000001");
  expect(await readFile(join(folder, IDENTITY_FILE), "utf-8")).toBe(before);
  expect((await stat(join(folder, IDENTITY_FILE))).mtimeMs).toBe(mtime);
  expect((await readIdentity(folder)).kind).toBe("ok");
  const after = await readdir(root, { recursive: true });
  expect(after.filter((p) => p.startsWith("Drive copy"))).toEqual(
    entries.filter((p) => p.startsWith("Drive copy")),
  );
});

const ID = "0192f0c4-aaaa-7000-8000-000000000001";
const identityOf = (id: string) => ({
  version: 1 as const,
  id,
  name: "Work",
  color: "sky" as const,
  createdAt: 5,
});

it("adoptId never mints a copy id for an id that is already registered", async () => {
  const registry = await WorkspaceRegistry.open({
    preferencesFile: join(root, "userData", "preferences.json"),
    defaultDirectory: join(root, "Default"),
    newId: () => "minted-should-not-be-used",
  });
  const first = join(root, "First");
  const second = join(root, "Second");
  await mkdir(first);
  await mkdir(second);
  await writeIdentity(first, identityOf(ID));
  await writeIdentity(second, identityOf(ID));
  expect((await registry.add(first, { adoptId: ID })).ok).toBe(true);
  const before = await readFile(join(second, IDENTITY_FILE), "utf-8");

  const again = await registry.add(second, { adoptId: ID });

  expect(again.ok).toBe(false);
  expect(await readFile(join(second, IDENTITY_FILE), "utf-8")).toBe(before);
});

it("two concurrent adoptId adds for one id leave one registry entry", async () => {
  const registry = await WorkspaceRegistry.open({
    preferencesFile: join(root, "userData", "preferences.json"),
    defaultDirectory: join(root, "Default"),
    newId: () => "minted-should-not-be-used",
  });
  const folder = join(root, "Folder");
  await mkdir(folder);
  await writeIdentity(folder, identityOf(ID));

  // Hold the registry's update lock so both adds pass their pre-checks before either pushes.
  let release!: () => void;
  const held = withLock(
    "workspaces:registry:update",
    () => new Promise<void>((resolve) => (release = resolve)),
  );
  const pending = Promise.all([
    registry.add(folder, { adoptId: ID }),
    registry.add(folder, { adoptId: ID }),
  ]);
  await new Promise((resolve) => setTimeout(resolve, 100));
  release();
  await held;
  const results = await pending;

  expect(results.filter((r) => r.ok)).toHaveLength(1);
  expect(registry.entries().filter((e) => e.id === ID)).toHaveLength(1);
});

it("an ordinary add that raced an adoptId add of the same id keeps the ids unique", async () => {
  let minted = 0;
  const registry = await WorkspaceRegistry.open({
    preferencesFile: join(root, "userData", "preferences.json"),
    defaultDirectory: join(root, "Default"),
    newId: () => `minted-${++minted}`,
  });
  const adopted = join(root, "Adopted");
  const ordinary = join(root, "Ordinary");
  for (const folder of [adopted, ordinary]) {
    await mkdir(folder);
    await writeIdentity(folder, identityOf(ID));
  }

  let release!: () => void;
  const held = withLock(
    "workspaces:registry:update",
    () => new Promise<void>((resolve) => (release = resolve)),
  );
  const pending = Promise.all([registry.add(adopted, { adoptId: ID }), registry.add(ordinary)]);
  await new Promise((resolve) => setTimeout(resolve, 100));
  release();
  await held;
  const [first, second] = await pending;

  expect(first.ok).toBe(true);
  expect(second.ok).toBe(true);
  const ids = registry.entries().map((e) => e.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids).toContain(ID);
  expect(ids).toHaveLength(3);
});

it("adoptId refuses a folder with another id or no identity, writing nothing", async () => {
  const registry = await WorkspaceRegistry.open({
    preferencesFile: join(root, "userData", "preferences.json"),
    defaultDirectory: join(root, "Default"),
    newId: () => "minted-should-not-be-used",
  });
  const other = join(root, "Other");
  const plain = join(root, "Plain");
  await mkdir(other);
  await mkdir(plain);
  await writeIdentity(other, identityOf("0192f0c4-bbbb-7000-8000-000000000002"));

  expect((await registry.add(other, { adoptId: ID })).ok).toBe(false);
  expect((await registry.add(plain, { adoptId: ID })).ok).toBe(false);
  expect((await readIdentity(plain)).kind).toBe("absent");
});

it("adoptId refuses a path that is already registered under another id", async () => {
  const registry = await WorkspaceRegistry.open({
    preferencesFile: join(root, "userData", "preferences.json"),
    defaultDirectory: join(root, "Default"),
    newId: () => "minted-should-not-be-used",
  });
  const folder = join(root, "Known");
  await mkdir(folder);
  await writeIdentity(folder, identityOf("0192f0c4-bbbb-7000-8000-000000000002"));
  expect((await registry.add(folder)).ok).toBe(true);

  const refused = await registry.add(folder, { adoptId: ID });

  expect(refused.ok).toBe(false);
});
