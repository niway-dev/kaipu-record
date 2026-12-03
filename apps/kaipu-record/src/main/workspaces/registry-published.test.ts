import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkspaceRegistry, type RegistryEnv } from "./registry";

/** The cached `published` flag of the workspace directory (spec, Publishing). */

let root: string;
let userData: string;
let ids: number;

function env(): RegistryEnv {
  return {
    preferencesFile: join(userData, "preferences.json"),
    defaultDirectory: join(root, "Movies", "Kaipu Record"),
    now: () => 1_761_734_400_000,
    newId: () => `0192f0c4-0000-7000-8000-${String(++ids).padStart(12, "0")}`,
  };
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "kaipu-workspaces-published-"));
  userData = join(root, "userData");
  await mkdir(userData, { recursive: true });
  ids = 0;
});
afterEach(() => rm(root, { recursive: true, force: true }));

describe("registry published flag", () => {
  it("is off by default, persists, and survives a reopen", async () => {
    const registry = await WorkspaceRegistry.open(env());
    const id = registry.active().id;
    expect(registry.get(id)?.published).toBeUndefined();
    await registry.setPublished(id, true, "u1");
    expect(registry.get(id)?.published).toBe(true);
    const reopened = await WorkspaceRegistry.open(env());
    expect(reopened.get(id)?.published).toBe(true);
    expect(reopened.get(id)?.publishedBy).toBe("u1");
    const prefs = JSON.parse(await readFile(join(userData, "preferences.json"), "utf-8"));
    expect(prefs.workspaces.entries[0].published).toBe(true);
  });

  it("clears the flag by removing the key", async () => {
    const registry = await WorkspaceRegistry.open(env());
    const id = registry.active().id;
    await registry.setPublished(id, true, "u1");
    await registry.setPublished(id, false, "u1");
    expect(registry.get(id)?.published).toBeUndefined();
    const prefs = JSON.parse(await readFile(join(userData, "preferences.json"), "utf-8"));
    expect("published" in prefs.workspaces.entries[0]).toBe(false);
  });

  it("another account cannot clear the flag the first account cached", async () => {
    const registry = await WorkspaceRegistry.open(env());
    const id = registry.active().id;
    await registry.setPublished(id, true, "u1");
    await registry.setPublished(id, false, "u2");
    expect(registry.get(id)).toMatchObject({ published: true, publishedBy: "u1" });
  });

  it("ignores an unknown workspace", async () => {
    const registry = await WorkspaceRegistry.open(env());
    await expect(registry.setPublished("nope", true, "u1")).resolves.toBe(false);
  });
});
