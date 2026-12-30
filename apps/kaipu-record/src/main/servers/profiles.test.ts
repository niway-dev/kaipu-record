import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { countQueuedUploads, serverKey, ServerProfiles } from "./profiles";

const CLOUD = "https://api.cloud.example";
const STUDIO = "https://studio.example.com";
const DETAILS = { webUrl: "https://web.studio.example", cloudUploads: true };
const NOW = new Date("2026-12-29T10:00:00.000Z");

let userData: string;

beforeEach(async () => {
  userData = await mkdtemp(join(tmpdir(), "kaipu-servers-"));
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(userData, { recursive: true, force: true });
});

function open(): ServerProfiles {
  return new ServerProfiles({
    userData,
    cloudUrl: `${CLOUD}/`,
    cloudWebUrl: "https://web.cloud.example/",
    now: () => NOW,
  });
}

const savedFile = async () => JSON.parse(await readFile(join(userData, "servers.json"), "utf8"));

describe("ServerProfiles", () => {
  it("with no file has only Kaipu Cloud, active, and writes none", () => {
    const profiles = open();
    expect(profiles.list()).toEqual([
      {
        kind: "kaipu-cloud",
        origin: CLOUD,
        name: "Kaipu Cloud",
        directory: join(userData, "servers", serverKey(CLOUD)),
        webUrl: "https://web.cloud.example",
        cloudUploads: null,
      },
    ]);
    expect(profiles.active.origin).toBe(CLOUD);
    expect(existsSync(join(userData, "servers.json"))).toBe(false);
  });

  it("saves an added server owner-only, without Kaipu Cloud, and reads it back", async () => {
    open().add(STUDIO, "Studio", DETAILS);

    expect(await savedFile()).toEqual({
      version: 1,
      active: CLOUD,
      servers: [{ origin: STUDIO, name: "Studio", addedAt: NOW.toISOString() }],
    });
    expect((await stat(join(userData, "servers.json"))).mode & 0o777).toBe(0o600);
    expect(open().profile(STUDIO)).toMatchObject({
      kind: "custom",
      name: "Studio",
      webUrl: DETAILS.webUrl,
      cloudUploads: true,
    });
  });

  it("gives each server its own folder, named after its origin", () => {
    expect(serverKey(STUDIO)).toMatch(/^[0-9a-f]{16}$/);
    expect(serverKey(STUDIO)).not.toBe(serverKey(CLOUD));
    // The origin is the identity: scheme and port are part of it.
    expect(serverKey("http://localhost:3000")).not.toBe(serverKey("http://localhost:3001"));
  });

  it("keeps the active server for the run; a switch is what the next launch reads", () => {
    const first = open();
    first.add(STUDIO, "Studio", DETAILS);
    expect(first.setActive(STUDIO)).toBe(true);
    expect(first.active.origin).toBe(CLOUD);
    expect(open().active.origin).toBe(STUDIO);
    expect(first.setActive("https://unknown.example")).toBe(false);
  });

  it("removes a server with its folder, never Kaipu Cloud and never the one in use", async () => {
    const first = open();
    first.add(STUDIO, "Studio", DETAILS);
    const directory = first.profile(STUDIO)!.directory;
    await writeFile(join(directory, "auth.enc"), "x");
    first.setActive(STUDIO);

    const onStudio = open();
    expect(onStudio.remove(STUDIO)).toBe(false);
    expect(onStudio.remove(CLOUD)).toBe(false);

    onStudio.setActive(CLOUD);
    const onCloud = open();
    expect(onCloud.remove(STUDIO)).toBe(true);
    expect(existsSync(directory)).toBe(false);
    expect((await savedFile()).servers).toEqual([]);
  });

  it("never removes the server a pending switch is about to start on", () => {
    const profiles = open();
    profiles.add(STUDIO, "Studio", DETAILS);
    profiles.setActive(STUDIO);

    expect(profiles.remove(STUDIO)).toBe(false);
    expect(open().active.origin).toBe(STUDIO);
  });

  // Permissions are how the deletion is made to fail: not on Windows, and root ignores them.
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "keeps a server listed when its folder cannot be deleted",
    async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const profiles = open();
      profiles.add(STUDIO, "Studio", DETAILS);
      const servers = join(userData, "servers");

      await chmod(servers, 0o500);
      const removed = profiles.remove(STUDIO);
      await chmod(servers, 0o700);

      expect(removed).toBe(false);
      expect(open().profile(STUDIO)).not.toBeNull();
      expect(error).toHaveBeenCalledWith("servers.remove.failed", expect.anything());
      expect(profiles.remove(STUDIO)).toBe(true);
    },
  );

  it.each([
    ["not JSON", "{nope"],
    ["another version", JSON.stringify({ version: 2, active: STUDIO, servers: [] })],
    [
      "an origin that would not have been saved",
      JSON.stringify({
        version: 1,
        active: "http://studio.example.com",
        servers: [{ origin: "http://studio.example.com", name: "S", addedAt: "x" }],
      }),
    ],
  ])("starts on Kaipu Cloud and keeps aside a file that is %s", async (_what, text) => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await mkdir(userData, { recursive: true });
    await writeFile(join(userData, "servers.json"), text);

    const profiles = open();

    expect(profiles.active.origin).toBe(CLOUD);
    expect(profiles.list()).toHaveLength(1);
    const aside = `servers.json.damaged-${NOW.getTime()}`;
    expect(await readdir(userData)).toContain(aside);
    expect(await readFile(join(userData, aside), "utf8")).toBe(text);
    expect(error).toHaveBeenCalledWith("servers.file.damaged");
  });

  it("drops a saved web address that would take an https server's sign-in to plain http", async () => {
    const first = open();
    first.add(STUDIO, "Studio", { webUrl: "http://localhost:3000", cloudUploads: true });
    expect(first.profile(STUDIO)).toMatchObject({ webUrl: null, cloudUploads: null });
  });

  it("writes nothing over a list it could not read", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    // A read that fails for any reason but "missing"; a folder does it, even as root.
    await mkdir(join(userData, "servers.json"));
    const profiles = open();

    expect(profiles.active.origin).toBe(CLOUD);
    expect(() => profiles.add(STUDIO, "Studio", DETAILS)).toThrow("servers.file.unreadable");
    expect((await readdir(userData)).sort()).toEqual(["servers", "servers.json"]);
    expect((await stat(join(userData, "servers.json"))).isDirectory()).toBe(true);
    expect(error).toHaveBeenCalled();
  });

  it("writes nothing over a damaged list it could not move aside", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await writeFile(join(userData, "servers.json"), "{nope");
    // A folder with something in it where the copy would go: the move fails.
    await mkdir(join(userData, `servers.json.damaged-${NOW.getTime()}`, "taken"), {
      recursive: true,
    });
    const profiles = open();

    expect(() => profiles.add(STUDIO, "Studio", DETAILS)).toThrow("servers.file.unreadable");
    expect(await readFile(join(userData, "servers.json"), "utf8")).toBe("{nope");
  });
});

describe("countQueuedUploads", () => {
  it("counts uploads still waiting, across accounts; unreadable files count nothing", async () => {
    const queue = join(userData, "cloud-transfers");
    await mkdir(queue, { recursive: true });
    const transfers = (...rows: Array<[string, string]>) =>
      JSON.stringify({ transfers: rows.map(([direction, state]) => ({ direction, state })) });
    await writeFile(
      join(queue, "u1.json"),
      transfers(["upload", "queued"], ["upload", "paused-offline"], ["upload", "completed"]),
    );
    await writeFile(
      join(queue, "u2.json"),
      transfers(["upload", "interrupted"], ["download", "queued"], ["upload", "cancelled"]),
    );
    await writeFile(join(queue, "u3.json"), "{broken");

    expect(countQueuedUploads(userData)).toBe(3);
    expect(countQueuedUploads(join(userData, "nowhere"))).toBe(0);
  });
});
