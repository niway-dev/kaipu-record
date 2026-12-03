import { afterEach, beforeEach, expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IDENTITY_FILE, readIdentity, writeIdentity } from "./identity";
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

  const added = await registry.add(folder);

  expect(added.ok && added.entry.id).toBe("0192f0c4-aaaa-7000-8000-000000000001");
  expect(await readFile(join(folder, IDENTITY_FILE), "utf-8")).toBe(before);
  expect((await stat(join(folder, IDENTITY_FILE))).mtimeMs).toBe(mtime);
  expect((await readIdentity(folder)).kind).toBe("ok");
  const after = await readdir(root, { recursive: true });
  expect(after.filter((p) => p.startsWith("Drive copy"))).toEqual(
    entries.filter((p) => p.startsWith("Drive copy")),
  );
});
