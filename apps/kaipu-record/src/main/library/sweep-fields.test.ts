import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LibraryVault, readSidecarStrict } from "./library-vault";

describe("LibraryVault — Sweep sidecar fields", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "kaipu-sweep-fields-"));
    await mkdir(join(dir, ".kaipu"), { recursive: true });
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  async function seed(id: string, bytes: string, sidecar: Record<string, unknown>): Promise<void> {
    await writeFile(join(dir, `${id}.mp4`), bytes);
    await writeFile(join(dir, ".kaipu", `${id}.json`), JSON.stringify(sidecar));
  }

  it("old sidecars without favourite or kept-until fields stay valid and keep their identity", async () => {
    const original = {
      sidecarVersion: 2,
      assetId: "11111111-1111-4111-8111-111111111111",
      title: "Old item",
      tagIds: ["t1"],
    };
    await seed("Old", "bytes", original);
    const read = await readSidecarStrict(join(dir, ".kaipu", "Old.json"));
    expect(read.status).toBe("ok");
    const vault = new LibraryVault(dir, "ws-1");
    const item = await vault.describe("Old");
    expect(item).toMatchObject({
      assetId: "11111111-1111-4111-8111-111111111111",
      title: "Old item",
    });
    expect(item?.favorite).toBeUndefined();
    expect(item?.sweepKeptUntil).toBeUndefined();
    expect(item?.metadataIssue).toBeUndefined();
  });

  it("reads and writes favourite and sweepKeptUntil, returning exact previous values", async () => {
    await seed("Clip", "bytes", {
      sidecarVersion: 2,
      assetId: "22222222-2222-4222-8222-222222222222",
      title: "Clip",
    });
    const vault = new LibraryVault(dir, "ws-1");
    const first = await vault.patchSweepFields("22222222-2222-4222-8222-222222222222", {
      favorite: true,
      sweepKeptUntil: 1234,
    });
    expect(first).toEqual({
      id: "Clip",
      previous: {},
    });
    expect(await vault.describe("Clip")).toMatchObject({ favorite: true, sweepKeptUntil: 1234 });

    const second = await vault.patchSweepFields("22222222-2222-4222-8222-222222222222", {
      favorite: false,
      sweepKeptUntil: null,
    });
    expect(second).toEqual({
      id: "Clip",
      previous: { favorite: true, sweepKeptUntil: 1234 },
    });
    const raw = JSON.parse(await readFile(join(dir, ".kaipu", "Clip.json"), "utf-8")) as Record<
      string,
      unknown
    >;
    expect(raw.favorite).toBe(false);
    expect(raw).not.toHaveProperty("sweepKeptUntil");

    const cleared = await vault.patchSweepFields("22222222-2222-4222-8222-222222222222", {
      favorite: null,
    });
    expect(cleared).toEqual({ id: "Clip", previous: { favorite: false } });
    expect(
      JSON.parse(await readFile(join(dir, ".kaipu", "Clip.json"), "utf-8")),
    ).not.toHaveProperty("favorite");
  });

  it("setFavorite follows the assetId across a rename and rejects wrong field types", async () => {
    await seed("Before", "bytes", {
      sidecarVersion: 2,
      assetId: "33333333-3333-4333-8333-333333333333",
      title: "Before",
    });
    const vault = new LibraryVault(dir, "ws-1");
    await vault.setFavorite("Before", "33333333-3333-4333-8333-333333333333", true);
    expect(await vault.describe("Before")).toMatchObject({ favorite: true });

    for (const bad of [
      { favorite: "yes" },
      { sweepKeptUntil: "tomorrow" },
      { sweepKeptUntil: null },
    ]) {
      await writeFile(
        join(dir, ".kaipu", "Bad.json"),
        JSON.stringify({ sidecarVersion: 2, assetId: "bad", ...bad }),
      );
      expect(await readSidecarStrict(join(dir, ".kaipu", "Bad.json"))).toMatchObject({
        status: "invalid-schema",
      });
    }
  });
});
