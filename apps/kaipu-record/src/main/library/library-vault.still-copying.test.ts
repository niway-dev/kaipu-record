import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LibraryVault } from "./library-vault";

/** Synced workspaces, layer 3 (spec: shared library design, AC5). */
describe("LibraryVault — still copying (AC5)", () => {
  let directory: string;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "kaipu-shared-"));
    await mkdir(join(directory, ".kaipu"), { recursive: true });
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  const synced = () => new LibraryVault(directory, "ws-1", undefined, async () => new Set());
  const old = async (name: string, bytes = 16) => {
    const path = join(directory, name);
    await writeFile(path, Buffer.alloc(bytes));
    const past = new Date(Date.now() - 120_000);
    await utimes(path, past, past);
  };
  const seedRecord = (id: string, assetId = `asset-${id}`) =>
    writeFile(
      join(directory, ".kaipu", `${id}.json`),
      JSON.stringify({ sidecarVersion: 2, assetId, title: id }),
    );

  it("AC5: a fresh file is Still copying; a size change re-arms it; a steady size clears it", async () => {
    const vault = synced();
    await writeFile(join(directory, "new.mp4"), Buffer.alloc(8));
    await seedRecord("new");
    expect((await vault.list())[0]!.stillCopying).toBe(true);
    // Listed again at once: a quick re-list is not a second poll, so it stays copying.
    expect((await vault.list())[0]!.stillCopying).toBe(true);
    // A poll later the file grew: still copying.
    vault.ageCopyHistoryForTest();
    await writeFile(join(directory, "new.mp4"), Buffer.alloc(32));
    expect((await vault.list())[0]!.stillCopying).toBe(true);
    // Another poll, same size: done.
    vault.ageCopyHistoryForTest();
    const steady = await vault.list();
    expect(steady[0]!.stillCopying).toBeUndefined();
  });

  it("AC5: an old file that never changes is not Still copying, and own files are exempt", async () => {
    await old("a.mp4");
    await seedRecord("a");
    expect((await synced().list())[0]!.stillCopying).toBeUndefined();
    const vault = synced();
    await writeFile(join(directory, "mine.mp4"), Buffer.alloc(8));
    await seedRecord("mine");
    vault.noteOwnFile("mine");
    expect((await vault.list())[0]!.stillCopying).toBeUndefined();
  });

  it("AC5/AC7: a plain workspace never reports Still copying", async () => {
    await writeFile(join(directory, "new.mp4"), Buffer.alloc(8));
    expect((await new LibraryVault(directory).list())[0]!.stillCopying).toBeUndefined();
  });

  it("AC5: history and own ids outlive one vault instance", async () => {
    await old("grow.mp4", 8);
    await seedRecord("grow");
    expect((await synced().list())[0]!.stillCopying).toBeUndefined();
    synced().ageCopyHistoryForTest();
    // Same old mtime, bigger file, listed through a different instance: still caught.
    await writeFile(join(directory, "grow.mp4"), Buffer.alloc(64));
    const past = new Date(Date.now() - 120_000);
    await utimes(join(directory, "grow.mp4"), past, past);
    expect((await synced().list())[0]!.stillCopying).toBe(true);

    await writeFile(join(directory, "mine.mp4"), Buffer.alloc(8));
    await seedRecord("mine");
    synced().noteOwnFile("mine");
    const mine = (await synced().list()).find((r) => r.id === "mine");
    expect(mine!.stillCopying).toBeUndefined();
  });

  it("an own-file exemption ends when the item is removed: a file that takes the name is checked", async () => {
    const vault = synced();
    await writeFile(join(directory, "mine.mp4"), Buffer.alloc(8));
    await seedRecord("mine");
    vault.noteOwnFile("mine");
    expect((await vault.list())[0]!.stillCopying).toBeUndefined();
    await vault.remove("mine");
    // Another Mac delivers a different file under the same name.
    await writeFile(join(directory, "mine.mp4"), Buffer.alloc(8));
    await seedRecord("mine", "asset-other");
    expect((await synced().list())[0]!.stillCopying).toBe(true);
  });

  it("clears the own-file exemption when reserve or reserveIncoming fails to write the sidecar", async () => {
    const vault = synced();
    // Replace `.kaipu` with a regular file so sidecar writes in `reserve` and `reserveIncoming` fail.
    await rm(join(directory, ".kaipu"), { recursive: true, force: true });
    await writeFile(join(directory, ".kaipu"), "not-a-dir");
    await expect(
      vault.reserve({ kind: "recording", title: "Failed", createdAt: Date.now() }),
    ).rejects.toThrow();
    await expect(
      vault.reserveIncoming("Incoming", { assetId: "asset-inc", title: "Incoming" }),
    ).rejects.toThrow();

    await rm(join(directory, ".kaipu"));
    await mkdir(join(directory, ".kaipu"), { recursive: true });
    await writeFile(join(directory, "Failed.mp4"), Buffer.alloc(8));
    await seedRecord("Failed", "asset-failed");
    await writeFile(join(directory, "Incoming.mp4"), Buffer.alloc(8));
    await seedRecord("Incoming", "asset-incoming");
    const listed = await synced().list();
    expect(listed.find((r) => r.id === "Failed")?.stillCopying).toBe(true);
    expect(listed.find((r) => r.id === "Incoming")?.stillCopying).toBe(true);
  });

  it("carries the own-file exemption across a rename so a fresh item stays ready", async () => {
    const vault = synced();
    await writeFile(join(directory, "Fresh.mp4"), Buffer.alloc(16));
    await seedRecord("Fresh", "asset-fresh");
    vault.noteOwnFile("Fresh");
    const renamed = await vault.renameItem({ id: "Fresh", assetId: "asset-fresh" }, "Renamed Take");
    expect(renamed.file).toBe("renamed");
    expect(renamed.recording.stillCopying).toBeUndefined();
    const listed = await synced().list();
    expect(listed.find((r) => r.assetId === "asset-fresh")?.stillCopying).toBeUndefined();
  });

  it("forgets a path the latest listing no longer sees", async () => {
    await writeFile(join(directory, "gone.mp4"), Buffer.alloc(8));
    await seedRecord("gone");
    expect((await synced().list())[0]!.stillCopying).toBe(true);
    await rm(join(directory, "gone.mp4"));
    await synced().list();
    await writeFile(join(directory, "gone.mp4"), Buffer.alloc(8));
    await utimes(join(directory, "gone.mp4"), new Date(0), new Date(0));
    expect((await synced().list())[0]!.stillCopying).toBeUndefined();
  });

  it("two overlapping listings on separate vault instances both complete with the shared history (the prune order itself is pinned in copy-state.test.ts)", async () => {
    await old("a.mp4", 8);
    await seedRecord("a");
    await synced().list(); // baseline: 8 bytes, not copying
    synced().ageCopyHistoryForTest();
    await writeFile(join(directory, "a.mp4"), Buffer.alloc(64));
    const past = new Date(Date.now() - 120_000);
    await utimes(join(directory, "a.mp4"), past, past);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const slow = new LibraryVault(directory, "ws-1", undefined, async () => {
      await gate;
      return new Set();
    });
    const first = slow.list(); // A starts and waits on the provider
    const second = await synced().list(); // B runs to its end meanwhile
    release();
    const firstDone = await first;
    expect(second[0]!.stillCopying).toBe(true);
    expect(firstDone[0]!.stillCopying).toBe(true);
    // The growth was not forgotten by either listing's prune.
    expect((await synced().list())[0]!.stillCopying).toBe(true);
  });
});
