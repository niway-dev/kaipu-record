import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultInstallationLabel, InstallationStore, macModelFamily } from "./installation";

let dir: string;
let file: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "kaipu-installation-"));
  file = join(dir, "installation.json");
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const mac = (model: string | null) => ({
  platform: "darwin" as const,
  macModel: () => model,
});

describe("macModelFamily", () => {
  it.each([
    ["MacBookPro18,3", "MacBook Pro"],
    ["MacBookAir10,1", "MacBook Air"],
    ["Macmini9,1", "Mac mini"],
    ["iMac21,1", "iMac"],
    ["Mac14,3", "Mac"],
    ["Mac13,1", "Mac"],
    [null, "Mac"],
    ["", "Mac"],
    ["Cristians-MacBook-Pro.local", "Mac"],
  ])("%s is %s", (model, family) => {
    expect(macModelFamily(model)).toBe(family);
  });
});

describe("defaultInstallationLabel", () => {
  it("names the model family and the OS on macOS", () => {
    expect(defaultInstallationLabel(mac("MacBookPro18,3"))).toBe("MacBook Pro · macOS");
    expect(defaultInstallationLabel(mac(null))).toBe("Mac · macOS");
  });

  it("is generic on other systems", () => {
    expect(defaultInstallationLabel({ platform: "linux", macModel: () => null })).toBe("Linux PC");
    expect(defaultInstallationLabel({ platform: "win32", macModel: () => null })).toBe(
      "Windows PC",
    );
  });

  it("never carries the computer name, even if the model source returns one", () => {
    const name = `${hostname()}-private-name`;
    const label = defaultInstallationLabel(mac(name));
    expect(label).not.toContain(name);
    expect(label).toBe("Mac · macOS");
  });
});

describe("InstallationStore", () => {
  it("generates a random id once and keeps it across launches", async () => {
    const first = await InstallationStore.open(file, mac("MacBookPro18,3"));
    const second = await InstallationStore.open(file, mac("MacBookPro18,3"));
    expect(first.id).toMatch(/^[0-9a-f-]{20,}$/);
    expect(second.id).toBe(first.id);
    const other = await InstallationStore.open(join(dir, "other.json"), mac(null));
    expect(other.id).not.toBe(first.id);
  });

  it("uses the default label until the user renames it, and keeps the rename", async () => {
    const store = await InstallationStore.open(file, mac("MacBookPro18,3"));
    expect(store.label()).toBe("MacBook Pro · macOS");
    await store.setLabel("  Laptop 1  ");
    expect(store.label()).toBe("Laptop 1");
    expect((await InstallationStore.open(file, mac(null))).label()).toBe("Laptop 1");
  });

  it("an empty rename goes back to the default; a long one is cut", async () => {
    const store = await InstallationStore.open(file, mac("MacBookAir10,1"));
    await store.setLabel("x".repeat(200));
    expect(store.label().length).toBe(60);
    await store.setLabel("   ");
    expect(store.label()).toBe("MacBook Air · macOS");
  });

  it("cuts a long label at a code point, never inside a surrogate pair", async () => {
    const store = await InstallationStore.open(file, mac("MacBookAir10,1"));
    await store.setLabel(`${"x".repeat(59)}😀tail`);
    expect(store.label()).toBe("x".repeat(59));
    await store.setLabel("😀".repeat(40));
    expect(store.label()).toBe("😀".repeat(30));
  });

  it("keeps the old label when the write fails", async () => {
    const store = await InstallationStore.open(file, mac(null));
    await store.setLabel("Laptop 1");
    await rm(dir, { recursive: true, force: true });
    await expect(store.setLabel("Laptop 2")).rejects.toBeDefined();
    expect(store.label()).toBe("Laptop 1");
    await mkdir(dir, { recursive: true });
    await store.setLabel("Laptop 3");
    expect(store.label()).toBe("Laptop 3");
  });

  it("overlapping renames land in call order, in memory and on disk", async () => {
    const store = await InstallationStore.open(file, mac(null));
    const names = Array.from({ length: 25 }, (_, i) => `Name ${i}`);
    await Promise.all(names.map((name) => store.setLabel(name)));
    expect(store.label()).toBe("Name 24");
    expect(JSON.parse(await readFile(file, "utf-8")).label).toBe("Name 24");
  });

  it("replaces a stored id the server would reject", async () => {
    for (const bad of ["has space1", "short", "x".repeat(65), "naïve-id-12"]) {
      await writeFile(file, JSON.stringify({ id: bad }), "utf-8");
      const store = await InstallationStore.open(file, mac("Mac14,2"));
      expect(store.id).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
      expect(store.id).not.toBe(bad);
    }
  });

  it("starts over from a file that does not parse", async () => {
    await writeFile(file, "{ nope", "utf-8");
    const store = await InstallationStore.open(file, mac(null));
    expect(store.id).toBeTruthy();
    expect(JSON.parse(await readFile(file, "utf-8")).id).toBe(store.id);
  });

  it("does not write over a file it cannot read: it throws instead of minting an id", async () => {
    // A directory where the file should be reads as EISDIR, not ENOENT.
    await mkdir(file);
    await expect(InstallationStore.open(file, mac(null))).rejects.toMatchObject({ code: "EISDIR" });
    expect((await stat(file)).isDirectory()).toBe(true);
  });
});
