import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { defaultCaptureName } from "@shared/default-capture-name";
import { LibraryVault, SYNCED_SIDECAR_READ_TIMEOUT_MS, type VaultReader } from "./library-vault";
import { fixVault, resumeOrphanManifests, scanVault, skipPaths } from "./vault-reconcile";
import { listFiles, makeVault, sidecar, snapshot } from "./vault-reconcile.test-helpers";

/** From the n-th call on, every `rename` fails: a crash (or a dead drive) at that point. */
const failure = vi.hoisted(() => ({ from: Infinity, calls: 0, source: "" }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  // A file is placed by a link (`safe-place`), a folder or sidecar by a rename: both move.
  const move =
    (fn: (from: string, to: string) => Promise<void>) => async (from: string, to: string) => {
      failure.calls += 1;
      if (
        failure.calls >= failure.from ||
        (failure.source && String(from).endsWith(failure.source))
      ) {
        throw Object.assign(new Error("EIO: injected"), { code: "EIO" });
      }
      return fn(from, to);
    };
  return { ...actual, rename: vi.fn(move(actual.rename)), link: vi.fn(move(actual.link)) };
});

const T0 = new Date(2026, 9, 29, 19, 57, 30).getTime();

/** The vault's files without the run log a fix writes. */
const itemFiles = async (directory: string): Promise<string[]> =>
  (await listFiles(directory)).filter((path) => !path.startsWith(".kaipu/reconcile/"));
const noWait = { delaysMs: [], sleep: async () => {} };

let directory = "";
afterEach(async () => {
  failure.from = Infinity;
  failure.calls = 0;
  failure.source = "";
  if (directory) await rm(directory, { recursive: true, force: true });
  directory = "";
});

const fix = (cloud: ReadonlySet<string> | "unknown" = "unknown", extra = {}) =>
  fixVault(directory, { cloud, retry: noWait, now: () => T0 + 60_000, ...extra });
const fixable = async (cloud: ReadonlySet<string> | "unknown" = "unknown") =>
  (await scanVault({ directory, cloud })).findings.filter((f) => f.fixable);
const json = async (path: string) => JSON.parse(await readFile(join(directory, path), "utf8"));

/** Every edge case at once (the plan's fixture). */
function edgeCaseVault(): Record<string, Parameters<typeof makeVault>[0][string]> {
  const files: Record<string, Parameters<typeof makeVault>[0][string]> = {
    // Old automatic titles, two in the same second (N6).
    "recording-2026-10-30-00-57-30.mp4": "payload:legacy-a",
    ".kaipu/recording-2026-10-30-00-57-30.json": sidecar({
      assetId: "legacy-a",
      createdAt: T0,
      title: "Recording — 10/29/2026, 7:57:30 PM",
      tagIds: ["tag-1"],
    }),
    ".kaipu/recording-2026-10-30-00-57-30.jpg": "payload:legacy-a-poster",
    ".kaipu/recording-2026-10-30-00-57-30.edit.json": "payload:legacy-a-session",
    ".kaipu/recording-2026-10-30-00-57-30.transcript.json": "payload:legacy-a-transcript",
    "recording-2026-10-30-00-57-30-b.mp4": "payload:legacy-b",
    ".kaipu/recording-2026-10-30-00-57-30-b.json": sidecar({
      assetId: "legacy-b",
      createdAt: T0,
      title: "Recording — 10/29/2026, 7:57:30 PM",
    }),
    "screenshot-2026-10-15T21-37-10-853Z.png": "payload:shot",
    ".kaipu/screenshot-2026-10-15T21-37-10-853Z.json": sidecar({ assetId: "shot" }),
    // A 2-item cycle.
    "X.mp4": "payload:x",
    ".kaipu/X.json": sidecar({ assetId: "x", title: "Y", createdAt: T0 }),
    "Y.mp4": "payload:y",
    ".kaipu/Y.json": sidecar({ assetId: "y", title: "X", createdAt: T0 + 1 }),
    // A rename in Finder: new media, old record.
    "Renamed in Finder.mp4": "payload:finder",
    ".kaipu/Before.json": sidecar({ assetId: "finder", title: "Before", tagIds: ["t"] }),
    ".kaipu/Before.jpg": "payload:finder-poster",
    // Cloud-only, and a record whose identity is in the catalog.
    ".kaipu/Cloud.json": sidecar({ assetId: "cloud-0", localRemovedAt: 1 }),
    ".kaipu/InCatalog.json": sidecar({ assetId: "cloud-1", title: "In catalog" }),
    // Ownerless companions.
    ".kaipu/Lost.jpg": "payload:lost",
    // Listed only.
    "Pair.mp4": "payload:pair-v",
    "Pair.png": "payload:pair-p",
    "Bad.mp4": "payload:bad",
    ".kaipu/Bad.json": "{corrupt",
    "A1.mp4": "payload:dup-1",
    ".kaipu/A1.json": sidecar({ assetId: "dup", title: "Dup one" }),
    "A2.mp4": "payload:dup-2",
    ".kaipu/A2.json": sidecar({ assetId: "dup", title: "Dup two" }),
    "Demo.mp4": "payload:shared-1",
    ".kaipu/Demo.json": sidecar({ assetId: "s1", title: "Shared one" }),
    "Demo.edit.mp4": "payload:shared-2",
    ".kaipu/Demo.edit.json": sidecar({ assetId: "s2", title: "Shared two" }),
    "Upper.MP4": "payload:upper",
  };
  // A 5-item chain: titles B…F over files A…E, F free.
  for (const [i, from] of ["A", "B", "C", "D", "E"].entries()) {
    const to = String.fromCharCode(from.charCodeAt(0) + 1);
    files[`${from}.mp4`] = `payload:chain-${from}`;
    files[`.kaipu/${from}.json`] = sidecar({
      assetId: `chain-${from}`,
      title: to,
      createdAt: T0 + i,
    });
  }
  // 101 items titled "Demo copy" (N11).
  for (let i = 1; i <= 101; i++) {
    files[`dc${i}.mp4`] = `payload:dc${i}`;
    files[`.kaipu/dc${i}.json`] = sidecar({
      assetId: `dc${i}`,
      title: "Demo copy",
      createdAt: T0 + i,
    });
  }
  return files;
}

describe("fixVault — every edge case at once", () => {
  // One Fix all over the plan's fixture, shared by the assertions below (it takes seconds).
  const cloud = new Set(["cloud-1"]);
  let vaultDir = "";
  let report: Awaited<ReturnType<typeof fixVault>>;
  let cloudOnlyBefore = "";
  beforeAll(async () => {
    vaultDir = await makeVault(edgeCaseVault());
    cloudOnlyBefore = await readFile(join(vaultDir, ".kaipu", "Cloud.json"), "utf8");
    report = await fixVault(vaultDir, { cloud, retry: noWait, now: () => T0 + 60_000 });
  }, 60_000);
  afterAll(async () => {
    await rm(vaultDir, { recursive: true, force: true });
  });
  const read = (path: string) => readFile(join(vaultDir, path), "utf8");
  const readJson = async (path: string) => JSON.parse(await read(path));

  it("leaves only listed findings, with nothing failed or kept", async () => {
    expect(report.failed).toEqual([]);
    expect(report.kept).toEqual([]);
    const { findings } = await scanVault({ directory: vaultDir, cloud });
    expect(findings.filter((f) => f.fixable)).toEqual([]);
    expect(findings.map((f) => f.kind).sort()).toEqual([
      "duplicate-identity",
      "duplicate-identity",
      "not-recognized",
      "shared-companion",
      "shared-companion",
      "stem-conflict",
      "stem-conflict",
      "unreadable-record",
    ]);
  });

  it("old titles become the default name, with suffixes in capture order (N6), tags and companions kept", async () => {
    const name = defaultCaptureName("recording", new Date(T0));
    expect(await readJson(`.kaipu/${name}.json`)).toMatchObject({
      assetId: "legacy-a",
      title: name,
      tagIds: ["tag-1"],
    });
    expect(await read(`${name}.mp4`)).toBe("payload:legacy-a");
    expect(await read(`.kaipu/${name}.jpg`)).toBe("payload:legacy-a-poster");
    expect(await read(`.kaipu/${name}.edit.json`)).toBe("payload:legacy-a-session");
    expect(await read(`.kaipu/${name}.transcript.json`)).toBe("payload:legacy-a-transcript");
    expect(await readdir(join(vaultDir, ".kaipu"))).not.toContain(
      "recording-2026-10-30-00-57-30.transcript.json",
    );
    expect((await readJson(`.kaipu/${name} (2).json`)).assetId).toBe("legacy-b");
  });

  it("a chain moves without suffixes; a cycle ends with one ' (2)'; 101 equal titles all align", async () => {
    for (const stem of ["B", "C", "D", "E", "F"]) {
      const from = String.fromCharCode(stem.charCodeAt(0) - 1);
      expect((await readJson(`.kaipu/${stem}.json`)).assetId, stem).toBe(`chain-${from}`);
      expect(await read(`${stem}.mp4`)).toBe(`payload:chain-${from}`);
    }
    const root = await readdir(vaultDir);
    expect(root).not.toContain("A.mp4");
    const cycle = root.filter((n) => /^[XY]( \(2\))?\.mp4$/.test(n)).sort();
    expect(cycle).toHaveLength(2);
    expect(cycle.filter((n) => n.includes("(2)"))).toHaveLength(1);
    const copies = root.filter((n) => n.startsWith("Demo copy"));
    expect(copies).toHaveLength(101);
    expect(copies).toContain("Demo copy.mp4");
    expect(copies).toContain("Demo copy (99).mp4");
  });

  it("a Finder rename becomes a new item; its old record goes to orphans with a manifest", async () => {
    const items = await new LibraryVault(vaultDir).list();
    const adopted = items.find((i) => i.id === "Renamed in Finder")!;
    expect(adopted.title).toBe("Renamed in Finder");
    expect(adopted.assetId).not.toBe("finder");
    expect(report.orphansDir).toMatch(/^\.kaipu\/orphans\/[^/]+$/);
    const manifest = await readJson(`${report.orphansDir}/manifest.json`);
    const entry = manifest.entries.find((e: { assetId?: string }) => e.assetId === "finder");
    expect(entry).toMatchObject({ status: "complete", title: "Before" });
    expect(await read(`${report.orphansDir}/Before.jpg`)).toBe("payload:finder-poster");
    expect((await readJson(`${report.orphansDir}/Before.json`)).tagIds).toEqual(["t"]);
  });

  it("a record whose identity is in the catalog becomes cloud-only; one already cloud-only is untouched", async () => {
    expect((await readJson(".kaipu/InCatalog.json")).localRemovedAt).toBe(T0 + 60_000);
    expect(await read(".kaipu/Cloud.json")).toBe(cloudOnlyBefore);
  });

  // Last: it runs Fix all again.
  it("a second Fix all finds nothing to do and only writes its own log", async () => {
    const before = await snapshot(vaultDir);
    const again = await fixVault(vaultDir, { cloud, retry: noWait, now: () => T0 + 60_000 });
    expect(again).toMatchObject({ fixed: 0, movedToOrphans: 0, failed: [], kept: [] });
    expect(again.orphansDir).toBeNull();
    const after = await snapshot(vaultDir);
    const changed = Object.keys(after).filter((k) => after[k] !== before[k]);
    expect(changed.every((k) => k.startsWith(".kaipu/reconcile"))).toBe(true);
  });
});

describe("fixVault — renames are planned from a fresh scan", () => {
  it("an adopted fullwidth name is titled as on disk, then moves to its NFKC stem", async () => {
    directory = await makeVault({ "\uFF21.mp4": "payload:fullwidth" });
    const report = await fix();
    expect(report).toMatchObject({ fixed: 1, failed: [], kept: [] });
    expect(await readFile(join(directory, "A.mp4"), "utf8")).toBe("payload:fullwidth");
    expect((await json(".kaipu/A.json")).title).toBe("\uFF21");
    expect(await fixable()).toEqual([]);
  });
});

describe("fixVault — kept, not forced", () => {
  it("an item open in the editor keeps its name (C2); the next press picks it up", async () => {
    directory = await makeVault({
      "old.mp4": "v",
      ".kaipu/old.json": sidecar({ assetId: "e1", title: "New" }),
    });
    const report = await fix("unknown", {
      isEditing: (_id: string, assetId: string) => assetId === "e1",
    });
    expect(report.kept).toEqual([{ path: "old.mp4", reason: "editing" }]);
    expect(await readdir(directory)).toContain("old.mp4");
    const next = await fix();
    expect(next.fixed).toBe(1);
    expect(await readdir(directory)).toContain("New.mp4");
  });

  it("an item being uploaded keeps its name and reports uploading; the next press renames it", async () => {
    directory = await makeVault({
      "old.mp4": "v",
      ".kaipu/old.json": sidecar({ assetId: "u1", title: "New" }),
    });
    const report = await fix("unknown", {
      isUploading: (_id: string, assetId: string) => assetId === "u1",
    });
    expect(report.kept).toEqual([{ path: "old.mp4", reason: "uploading" }]);
    expect(await readdir(directory)).toContain("old.mp4");
    const next = await fix();
    expect(next.fixed).toBe(1);
    expect(await readdir(directory)).toContain("New.mp4");
  });
});

describe("fixVault — unticked findings (NIW2-598)", () => {
  it("reads the renderer's skip list defensively: a malformed payload skips nothing", () => {
    expect([...skipPaths(undefined)]).toEqual([]);
    expect([...skipPaths("old.mp4")]).toEqual([]);
    expect([...skipPaths({ 0: "old.mp4" })]).toEqual([]);
    expect([...skipPaths(["a.mp4", 1, null, "b.png"])]).toEqual(["a.mp4", "b.png"]);
  });

  it("leaves every skipped path as it is, fixes the rest, and counts nothing skipped as failed", async () => {
    directory = await makeVault({
      "old.mp4": "v",
      ".kaipu/old.json": sidecar({ assetId: "s1", title: "New" }),
      "other.mp4": "w",
      ".kaipu/other.json": sidecar({ assetId: "s2", title: "Other title" }),
      "loose.png": "p",
      ".kaipu/gone.json": sidecar({ assetId: "s3", title: "Gone" }),
    });
    const before = await fixable();
    const byKind = (kind: string) => before.filter((f) => f.kind === kind).map((f) => f.path);
    expect(byKind("name-mismatch").sort()).toEqual(["old.mp4", "other.mp4"]);
    const skip = new Set(["old.mp4", ...byKind("missing-sidecar"), ...byKind("missing-media")]);

    const report = await fix("unknown", { skip });
    expect(report.failed).toEqual([]);
    expect(report.fixed).toBe(1);
    expect(report.movedToOrphans).toBe(0);
    const files = await readdir(directory);
    expect(files).toEqual(expect.arrayContaining(["old.mp4", "Other title.mp4", "loose.png"]));
    expect(await readdir(join(directory, ".kaipu"))).toContain("gone.json");
    // Whatever was skipped is still there for the next press.
    expect((await fixable()).map((f) => f.path).sort()).toEqual([...skip].sort());
  });
});

describe("fixVault — every payload survives a failure at any point", () => {
  it(
    "fails every rename from the n-th on, then a clean run finishes the job",
    { timeout: 60_000 },
    async () => {
      const small = {
        "recording-2026-10-30-00-57-30.mp4": "payload:a",
        ".kaipu/recording-2026-10-30-00-57-30.json": sidecar({
          assetId: "a",
          createdAt: T0,
          title: "Recording — 10/29/2026, 7:57:30 PM",
          tagIds: ["tag-a"],
        }),
        ".kaipu/recording-2026-10-30-00-57-30.jpg": "payload:a-poster",
        ".kaipu/recording-2026-10-30-00-57-30.assets/s.png": "payload:a-slide",
        "X.mp4": "payload:x",
        ".kaipu/X.json": sidecar({ assetId: "x", title: "Y", createdAt: T0 }),
        "Y.mp4": "payload:y",
        ".kaipu/Y.json": sidecar({ assetId: "y", title: "X", createdAt: T0 + 1 }),
        "Fresh.mp4": "payload:fresh",
        ".kaipu/Gone.json": sidecar({ assetId: "gone", title: "Gone" }),
        ".kaipu/Gone.jpg": "payload:gone-poster",
        ".kaipu/Lost.jpg": "payload:lost",
      };
      const payloads = Object.values(small).filter((v) => v.startsWith("payload:"));
      const identities = ["a", "x", "y", "gone"];

      // Count the renames a clean run makes, then fail from each of them.
      directory = await makeVault(small);
      failure.calls = 0;
      await fix();
      const total = failure.calls;
      await rm(directory, { recursive: true, force: true });
      expect(total).toBeGreaterThan(5);

      for (let n = 1; n <= total; n++) {
        directory = await makeVault(small);
        failure.calls = 0;
        failure.from = n;
        await fix().catch(() => undefined);
        failure.from = Infinity;

        const contents = await Promise.all(
          (await listFiles(directory)).map((path) => readFile(join(directory, path), "utf8")),
        );
        for (const payload of payloads)
          expect(contents, `${payload} after #${n}`).toContain(payload);
        for (const id of identities) {
          expect(
            contents.some(
              (c) => c.includes(`"assetId": "${id}"`) || c.includes(`"assetId":"${id}"`),
            ),
            `identity ${id} after #${n}`,
          ).toBe(true);
        }

        const report = await fix();
        expect(report.failed, `retry after #${n}`).toEqual([]);
        expect(await fixable(), `converged after #${n}`).toEqual([]);
        await rm(directory, { recursive: true, force: true });
      }
      directory = "";
    },
  );
});

describe("orphan manifests", () => {
  it("a pending entry is completed into its own run folder; a reused source is not taken", async () => {
    directory = await makeVault({
      ".kaipu/orphans/run-1/manifest.json": JSON.stringify({
        version: 1,
        runId: "run-1",
        entries: [
          {
            kind: "missing-media",
            stem: "Gone",
            title: "Gone",
            assetId: "g",
            status: "pending",
            files: [
              { from: ".kaipu/Gone.jpg", to: "Gone.jpg" },
              { from: ".kaipu/Gone.json", to: "Gone.json" },
            ],
          },
        ],
      }),
      // The poster moved before the crash; a new capture since reused the stem's poster path.
      ".kaipu/orphans/run-1/Gone.jpg": "payload:old-poster",
      ".kaipu/Gone.jpg": "payload:new-poster",
      ".kaipu/Gone.json": sidecar({ assetId: "g", title: "Gone" }),
    });
    const result = await resumeOrphanManifests(directory);
    expect(result.conflicts).toEqual([".kaipu/Gone.jpg"]);
    expect(await readFile(join(directory, ".kaipu", "Gone.jpg"), "utf8")).toBe(
      "payload:new-poster",
    );
    expect(await readFile(join(directory, ".kaipu/orphans/run-1/Gone.jpg"), "utf8")).toBe(
      "payload:old-poster",
    );
    expect((await json(".kaipu/orphans/run-1/Gone.json")).assetId).toBe("g");
    expect((await json(".kaipu/orphans/run-1/manifest.json")).entries[0].status).toBe("complete");
  });

  it("each run gets its own folder, and an orphan destination is never overwritten", async () => {
    directory = await makeVault({ ".kaipu/Lost.jpg": "one" });
    const first = await fix();
    await writeFile(join(directory, ".kaipu", "Lost.jpg"), "two");
    const second = await fix();
    expect(first.orphansDir).not.toBe(second.orphansDir);
    expect(await readFile(join(directory, first.orphansDir!, "Lost.jpg"), "utf8")).toBe("one");
    expect(await readFile(join(directory, second.orphansDir!, "Lost.jpg"), "utf8")).toBe("two");
  });
});

describe("an unreadable record survives everything (F9)", () => {
  it("scan → fix another item → refresh → backfill leaves it byte-identical", async () => {
    directory = await makeVault({
      "Bad.mp4": "v",
      ".kaipu/Bad.json": '{"title": "Mine", "tagIds": ["x"]',
      "other.mp4": "v",
      ".kaipu/other.json": sidecar({ assetId: "o", title: "Other" }),
    });
    const before = await readFile(join(directory, ".kaipu", "Bad.json"));
    await scanVault({ directory, cloud: "unknown" });
    await fix();
    const vault = new LibraryVault(directory);
    expect((await vault.list()).find((i) => i.id === "Bad")!.metadataIssue).toBeDefined();
    await vault.backfill("Bad", { durationSeconds: 1, thumbnail: null }).catch(() => undefined);
    expect(await readFile(join(directory, ".kaipu", "Bad.json"))).toEqual(before);
    expect(await readdir(directory)).toContain("Other.mp4");
  });
});

describe("shared companions are protected whoever owns the other side (M7)", () => {
  const OLD_TITLE = "Recording — 10/29/2026, 7:57:30 PM";
  const shared = sidecar({ assetId: "s2", title: OLD_TITLE, createdAt: T0 });
  // `.kaipu/Demo.edit.json` is both Demo's edit session and Demo.edit's record.
  it.each([
    ["a stem conflict", { "Demo.mp4": "payload:v", "Demo.png": "payload:p" }],
    ["a symlink", { "target.bin": "payload:t", "Demo.mp4": { symlink: "target.bin" } }],
    ["an empty file", { "Demo.mp4": "" }],
    ["an uppercase extension", { "Demo.MP4": "payload:upper" }],
  ] as const)(
    "next to %s, the shared record is never retitled, adopted or renamed",
    async (_, others) => {
      directory = await makeVault({
        ...others,
        "Demo.edit.mp4": "payload:edit-item",
        ".kaipu/Demo.edit.json": shared,
      });
      const before = await snapshot(directory);
      const findings = (await scanVault({ directory, cloud: "unknown" })).findings;
      expect(findings.find((f) => f.path === "Demo.edit.mp4")).toMatchObject({
        kind: "shared-companion",
        fixable: false,
      });
      await fix();
      const after = await snapshot(directory);
      // Every file byte-identical (folders change: the run writes its log).
      for (const key of Object.keys(before).filter((k) => !before[k]!.startsWith("dir@"))) {
        expect(after[key], key).toBe(before[key]);
      }
    },
  );

  it("a vault-owned stem protects the companions it shares, and no adoption creates one", async () => {
    directory = await makeVault({
      "tags.mp4": "payload:tags",
      "tags.edit.mp4": "payload:tags-edit",
      "Demo.mp4": "",
      "Demo.cursor.mp4": "payload:cursor-item",
    });
    await fix();
    const files = await listFiles(directory);
    expect(files).not.toContain(".kaipu/tags.edit.json");
    expect(files).not.toContain(".kaipu/Demo.cursor.json");
    expect(files).toEqual(
      expect.arrayContaining(["tags.edit.mp4", "Demo.cursor.mp4", "tags.mp4", "Demo.mp4"]),
    );
  });
});

describe("the tag registry belongs to the vault, never to media named `tags`", () => {
  it("tags.mp4 is listed only; Fix all, a refresh and every mutation leave the registry byte-identical", async () => {
    const registry = JSON.stringify({ version: 1, tags: [{ id: "t1", name: "Work" }] }, null, 2);
    directory = await makeVault({
      "tags.mp4": "payload:tags-media",
      ".kaipu/tags.json": registry,
      "other.mp4": "payload:other",
      ".kaipu/other.json": sidecar({ assetId: "o", title: "Other" }),
    });
    const registryBytes = () => readFile(join(directory, ".kaipu", "tags.json"), "utf8");

    const scanned = (await scanVault({ directory, cloud: "unknown" })).findings;
    expect(scanned.find((f) => f.path === "tags.mp4")).toMatchObject({ fixable: false });

    const report = await fix();
    expect(report.failed).toEqual([]);
    expect(await registryBytes()).toBe(registry);
    expect(await readdir(directory)).toEqual(expect.arrayContaining(["tags.mp4", "Other.mp4"]));

    const vault = new LibraryVault(directory);
    const listed = await vault.list();
    expect(listed.find((i) => i.id === "tags")!.metadataIssue).toBeDefined();
    for (const mutation of [
      () => vault.renameItem({ id: "tags", assetId: "x" }, "Renamed"),
      () => vault.writeMeta("tags", { title: "x" }),
      () => vault.adoptMedia("tags", { title: "x", createdAt: T0 }),
      () => vault.removeLocalCopy("tags"),
      () => vault.remove("tags"),
    ]) {
      await mutation().catch(() => undefined);
    }
    expect(await registryBytes()).toBe(registry);
    expect(await readFile(join(directory, "tags.mp4"), "utf8")).toBe("payload:tags-media");
    expect(await fixable()).toEqual([]);
  });
});

describe("scanVault — 10k items (F8)", () => {
  it("scans a 10k-item vault with no findings", { timeout: 120_000 }, async () => {
    directory = await makeVault({});
    await mkdir(join(directory, ".kaipu"), { recursive: true });
    const writes: Promise<void>[] = [];
    for (let i = 0; i < 10_000; i++) {
      writes.push(writeFile(join(directory, `item ${i}.mp4`), "v"));
      writes.push(
        writeFile(
          join(directory, ".kaipu", `item ${i}.json`),
          sidecar({ assetId: `i${i}`, title: `item ${i}` }),
        ),
      );
      if (writes.length > 500) await Promise.all(writes.splice(0));
    }
    await Promise.all(writes);
    const { findings } = await scanVault({ directory, cloud: "unknown" });
    expect(findings).toEqual([]);
  });
});

describe("fixVault — a stem shared with an ignored media file", () => {
  it("adopts, retitles and renames nothing on it: its companions stay with every owner", async () => {
    directory = await makeVault({
      "Demo.mp4": "lower",
      ".kaipu/Demo.json": sidecar({ assetId: "d", title: "Renamed" }),
      "Demo.PNG": "ignored",
      ".kaipu/Demo.jpg": "poster",
    });
    const payloads = async () =>
      Object.fromEntries(
        Object.entries(await snapshot(directory)).filter(
          ([path]) => path !== ".kaipu" && !path.startsWith(".kaipu/reconcile"),
        ),
      );
    const before = await payloads();
    const report = await fix();
    expect(report.failed).toEqual([]);
    expect(report.remaining.map((f) => [f.kind, f.path])).toEqual([
      ["stem-conflict", "Demo.mp4"],
      ["stem-conflict", "Demo.PNG"],
    ]);
    expect(await payloads()).toEqual(before);
  });
});

describe("fixVault — an orphan bundle with a file that did not move", () => {
  it("stays pending, and the next run completes the same bundle in its original folder", async () => {
    directory = await makeVault({
      ".kaipu/Gone.json": sidecar({ assetId: "g", title: "Gone" }),
      ".kaipu/Gone.jpg": "poster",
    });
    failure.source = "/.kaipu/Gone.jpg";
    const first = await fix();
    failure.source = "";
    expect(first.failed.map((f) => f.path)).toContain(".kaipu/Gone.jpg");
    const runs = await readdir(join(directory, ".kaipu", "orphans"));
    expect(runs).toHaveLength(1);
    const run = `.kaipu/orphans/${runs[0]}`;
    const manifest = await json(`${run}/manifest.json`);
    expect(manifest.entries).toHaveLength(1);
    expect(manifest.entries[0]).toMatchObject({ stem: "Gone", status: "pending" });

    const second = await fix();
    expect(second.failed).toEqual([]);
    // The poster joined its record in the first run's bundle; no second bundle was opened.
    expect(await readdir(join(directory, ".kaipu", "orphans"))).toEqual(runs);
    expect(await readFile(join(directory, run, "Gone.jpg"), "utf8")).toBe("poster");
    expect((await json(`${run}/Gone.json`)).assetId).toBe("g");
    const after = await json(`${run}/manifest.json`);
    expect(after.entries).toHaveLength(1);
    expect(after.entries[0]).toMatchObject({ stem: "Gone", status: "complete" });
  });
  it("a replay that fails again never splits the bundle: its file waits for the original entry", async () => {
    directory = await makeVault({
      ".kaipu/Gone.json": sidecar({ assetId: "g", title: "Gone" }),
      ".kaipu/Gone.jpg": "poster",
    });
    // The poster's move fails in the first run and again in the second run's replay; the
    // second run must not then classify it afresh into a bundle of its own.
    failure.source = "/.kaipu/Gone.jpg";
    await fix();
    const second = await fix();
    failure.source = "";
    expect(second.failed.map((f) => f.path)).toContain(".kaipu/Gone.jpg");
    expect(await readFile(join(directory, ".kaipu/Gone.jpg"), "utf8")).toBe("poster");
    const runs = await readdir(join(directory, ".kaipu", "orphans"));
    expect(runs).toHaveLength(1);
    const run = `.kaipu/orphans/${runs[0]}`;
    expect((await json(`${run}/manifest.json`)).entries[0]).toMatchObject({ status: "pending" });

    // Healthy again: the replay lands the poster beside its record, in the original bundle.
    const third = await fix();
    expect(third.failed).toEqual([]);
    expect(await readdir(join(directory, ".kaipu", "orphans"))).toEqual(runs);
    expect(await readFile(join(directory, run, "Gone.jpg"), "utf8")).toBe("poster");
    expect((await json(`${run}/Gone.json`)).assetId).toBe("g");
    const after = await json(`${run}/manifest.json`);
    expect(after.entries).toHaveLength(1);
    expect(after.entries[0]).toMatchObject({ stem: "Gone", status: "complete" });
  });

  it.each([
    ["renamed", sidecar({ assetId: "n", title: "New title" })],
    ["retitled", sidecar({ assetId: "n", title: "Recording — 10/29/2026, 7:57:30 PM" })],
    ["adopted", null],
  ])(
    "a new item on a held stem is not %s while the replay of its file is pending",
    async (_action, record) => {
      directory = await makeVault({
        ".kaipu/Gone.json": sidecar({ assetId: "g", title: "Gone" }),
        ".kaipu/Gone.jpg": "poster",
      });
      failure.source = "/.kaipu/Gone.jpg";
      await fix();
      // A new capture reuses the freed stem while the old poster still waits for its bundle.
      await writeFile(join(directory, "Gone.mp4"), "new take");
      if (record) await writeFile(join(directory, ".kaipu/Gone.json"), record);
      const before = await snapshot(directory);
      const second = await fix();
      failure.source = "";

      expect(await readFile(join(directory, ".kaipu/Gone.jpg"), "utf8")).toBe("poster");
      expect(await readFile(join(directory, "Gone.mp4"), "utf8")).toBe("new take");
      // Nothing outside the run bookkeeping appeared or went away.
      const items = (files: Record<string, string>) =>
        Object.keys(files)
          .filter((path) => !/^\.kaipu\/(?:orphans|reconcile)/.test(path))
          .sort();
      expect(items(await snapshot(directory))).toEqual(items(before));
      if (record) {
        expect(await readFile(join(directory, ".kaipu/Gone.json"), "utf8")).toBe(record);
      }
      expect(second.failed).toContainEqual({
        path: "Gone.mp4",
        error: expect.stringContaining("pending orphan move"),
      });
    },
  );
});

describe("fixVault on a synced workspace: every scan reads through the workspace's vault (AC13)", () => {
  it("mints an identity into a readable record that has none, so the fix can retitle and rename it", async () => {
    directory = await makeVault({
      "recording-2026-10-30-00-57-30.mp4": "video-a",
      ".kaipu/recording-2026-10-30-00-57-30.json": sidecar({ createdAt: T0 }),
      "Plain Name.mp4": "video-b",
      ".kaipu/Plain Name.json": sidecar({ createdAt: T0 }),
    });
    const vault = new LibraryVault(directory, "ws-1", undefined, async () => new Set<string>());
    const before = await vault.list();
    // A synced workspace mints nowhere on its own: both are read-only until the user asks.
    expect(before.every((item) => item.metadataIssue === "unreadable")).toBe(true);

    const report = await fixVault(directory, {
      cloud: "unknown",
      vault,
      retry: noWait,
      now: () => T0 + 60_000,
    });

    expect(report.failed).toEqual([]);
    const after = await vault.list();
    expect(after).toHaveLength(2);
    for (const item of after) {
      expect(item.metadataIssue).toBeUndefined();
      expect(item.assetId).toEqual(expect.any(String));
      expect(item.assetId.startsWith("unreadable:")).toBe(false);
    }
  });

  it("counts missing-identity findings and fixes, and writes nothing for one the user unticked", async () => {
    directory = await makeVault({
      "Demo.mp4": "video-a",
      ".kaipu/Demo.json": sidecar({ title: "Demo", createdAt: T0 }),
      "Other.mp4": "video-b",
      ".kaipu/Other.json": sidecar({ title: "Other", createdAt: T0 }),
    });
    const vault = new LibraryVault(directory, "ws-1", undefined, async () => new Set<string>());
    const untouched = await readFile(join(directory, ".kaipu/Other.json"), "utf8");

    const report = await fixVault(directory, {
      cloud: "unknown",
      vault,
      retry: noWait,
      now: () => T0 + 60_000,
      skip: new Set(["Other.mp4"]),
    });

    expect(report.failed).toEqual([]);
    expect(report.counts["missing-identity"]).toBe(2);
    expect(report.fixed).toBe(1);
    expect(JSON.parse(await readFile(join(directory, ".kaipu/Demo.json"), "utf8"))).toMatchObject({
      sidecarVersion: 2,
      assetId: expect.any(String),
      title: "Demo",
    });
    expect(await readFile(join(directory, ".kaipu/Other.json"), "utf8")).toBe(untouched);
  });

  it("does not count a fix when an identity arrived between the scan and the write", async () => {
    directory = await makeVault({
      "Demo.mp4": "video-a",
      ".kaipu/Demo.json": sidecar({ title: "Demo", createdAt: T0 }),
    });
    const vault = new LibraryVault(directory, "ws-1", undefined, async () => new Set<string>());
    const arrived = sidecar({ assetId: "from-other-device", title: "Demo", createdAt: T0 });
    const mint = vault.mintIdentity.bind(vault);
    vi.spyOn(vault, "mintIdentity").mockImplementation(async (id) => {
      await writeFile(join(directory, ".kaipu/Demo.json"), arrived);
      return mint(id);
    });

    const report = await fixVault(directory, {
      cloud: "unknown",
      vault,
      retry: noWait,
      now: () => T0 + 60_000,
    });

    expect(report.counts["missing-identity"]).toBe(1);
    expect(report.fixed).toBe(0);
    expect(await readFile(join(directory, ".kaipu/Demo.json"), "utf8")).toBe(arrived);
  });

  it("keeps a missing-identity item as changed when the mint finds an identity that arrived since the scan", async () => {
    directory = await makeVault({
      "Demo.mp4": "video-a",
      ".kaipu/Demo.json": sidecar({ title: "Demo", createdAt: T0 }),
    });
    const vault = new LibraryVault(directory, "ws-1", undefined, async () => new Set<string>());
    vi.spyOn(vault, "mintIdentity").mockResolvedValue({
      assetId: "from-other-device",
      minted: false,
    });

    const report = await fixVault(directory, {
      cloud: "unknown",
      vault,
      retry: noWait,
      now: () => T0 + 60_000,
    });

    expect(report.kept).toContainEqual({ path: "Demo.mp4", reason: "changed" });
    expect(report.fixed).toBe(0);
    expect(report.failed).toEqual([]);
  });

  it("reports a failure when the mint finds a missing-identity item gone", async () => {
    directory = await makeVault({
      "Demo.mp4": "video-a",
      ".kaipu/Demo.json": sidecar({ title: "Demo", createdAt: T0 }),
    });
    const vault = new LibraryVault(directory, "ws-1", undefined, async () => new Set<string>());
    vi.spyOn(vault, "mintIdentity").mockResolvedValue(null);

    const report = await fixVault(directory, {
      cloud: "unknown",
      vault,
      retry: noWait,
      now: () => T0 + 60_000,
    });

    expect(report.kept).toEqual([]);
    expect(report.fixed).toBe(0);
    expect(report.failed).toContainEqual({
      path: "Demo.mp4",
      error: expect.stringContaining("gone"),
    });
  });

  it("does not write the title or count the fix when the mint finds an identity that arrived since the scan", async () => {
    directory = await makeVault({
      "recording-2026-10-30-00-57-30.mp4": "video-a",
      ".kaipu/recording-2026-10-30-00-57-30.json": sidecar({ createdAt: T0 }),
    });
    const vault = new LibraryVault(directory, "ws-1", undefined, async () => new Set<string>());
    const arrived = sidecar({ assetId: "from-other-device", title: "Mine", createdAt: T0 });
    const mint = vault.mintIdentity.bind(vault);
    vi.spyOn(vault, "mintIdentity").mockImplementation(async (id) => {
      await writeFile(join(directory, ".kaipu/recording-2026-10-30-00-57-30.json"), arrived);
      return mint(id);
    });

    const report = await fixVault(directory, {
      cloud: "unknown",
      vault,
      retry: noWait,
      now: () => T0 + 60_000,
    });

    expect(report.counts["untitled-legacy"]).toBe(1);
    expect(report.kept).toContainEqual({
      path: "recording-2026-10-30-00-57-30.mp4",
      reason: "changed",
    });
    // The newer version kept its title, and nothing more was done to it in this run: the
    // rename step does not follow the newer record either; the next scan picks it up fresh.
    const [item] = await vault.list();
    expect(item).toMatchObject({ assetId: "from-other-device", title: "Mine" });
    expect(report.fixed).toBe(0);
    expect(report.failed).toEqual([]);
    expect(await itemFiles(directory)).toEqual([
      ".kaipu/recording-2026-10-30-00-57-30.json",
      "recording-2026-10-30-00-57-30.mp4",
    ]);
  });

  it("does not rename or count an item whose identity arrived between the scan and the rename-step mint", async () => {
    directory = await makeVault({
      "Old.mp4": "video-a",
      ".kaipu/Old.json": sidecar({ title: "New", createdAt: T0 }),
    });
    const vault = new LibraryVault(directory, "ws-1", undefined, async () => new Set<string>());
    const arrived = sidecar({ assetId: "from-other-device", title: "Newer", createdAt: T0 });
    const mint = vault.mintIdentity.bind(vault);
    vi.spyOn(vault, "mintIdentity").mockImplementation(async (id) => {
      await writeFile(join(directory, ".kaipu/Old.json"), arrived);
      return mint(id);
    });

    const report = await fixVault(directory, {
      cloud: "unknown",
      vault,
      retry: noWait,
      now: () => T0 + 60_000,
    });

    expect(report.kept).toContainEqual({ path: "Old.mp4", reason: "changed" });
    expect(report.fixed).toBe(0);
    expect(report.failed).toEqual([]);
    expect(await itemFiles(directory)).toEqual([".kaipu/Old.json", "Old.mp4"]);
  });

  it("reports a failure, not a kept item, when the mint finds the item gone (title step)", async () => {
    directory = await makeVault({
      "recording-2026-10-30-00-57-30.mp4": "video-a",
      ".kaipu/recording-2026-10-30-00-57-30.json": sidecar({ createdAt: T0 }),
    });
    const vault = new LibraryVault(directory, "ws-1", undefined, async () => new Set<string>());
    vi.spyOn(vault, "mintIdentity").mockResolvedValue(null);

    const report = await fixVault(directory, {
      cloud: "unknown",
      vault,
      retry: noWait,
      now: () => T0 + 60_000,
    });

    expect(report.kept).toEqual([]);
    expect(report.fixed).toBe(0);
    expect(report.failed).toContainEqual({
      path: "recording-2026-10-30-00-57-30.mp4",
      error: expect.stringContaining("gone"),
    });
  });

  it("reports a failure, not a kept item, when the mint finds the item gone (rename step)", async () => {
    directory = await makeVault({
      "Old.mp4": "video-a",
      ".kaipu/Old.json": sidecar({ title: "New", createdAt: T0 }),
    });
    const vault = new LibraryVault(directory, "ws-1", undefined, async () => new Set<string>());
    vi.spyOn(vault, "mintIdentity").mockResolvedValue(null);

    const report = await fixVault(directory, {
      cloud: "unknown",
      vault,
      retry: noWait,
      now: () => T0 + 60_000,
    });

    expect(report.kept).toEqual([]);
    expect(report.fixed).toBe(0);
    expect(report.failed).toContainEqual({
      path: "Old.mp4",
      error: expect.stringContaining("gone"),
    });
    expect(await itemFiles(directory)).toEqual([".kaipu/Old.json", "Old.mp4"]);
  });

  it("gives up on a record the provider never delivers in each scan that reads records, instead of reading it plainly", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      directory = await makeVault({
        "Clip.mp4": "video",
        ".kaipu/Clip.json": sidecar({ assetId: "a-1", title: "Clip", createdAt: T0 }),
        "Gone.mp4": "video",
        ".kaipu/Dead.json": sidecar({ assetId: "a-2", title: "Dead", createdAt: T0 }),
      });
      const asked: string[] = [];
      // The provider never delivers Clip.json; every other record reads normally. Those reads
      // settle in a microtask, so the fake clock below can never time one of them out while real
      // I/O is still pending (that made this test flaky under load).
      const reader: VaultReader = {
        readText: (path) => {
          asked.push(path);
          return path.endsWith("Clip.json")
            ? new Promise<string>(() => {})
            : Promise.resolve().then(() => readFileSync(path, "utf-8"));
        },
      };
      const vault = new LibraryVault(directory, "ws-1", reader, async () => new Set<string>());
      const fixing = fixVault(directory, {
        cloud: "unknown",
        vault,
        retry: noWait,
        now: () => T0 + 60_000,
      });
      // Each scan that reads Clip.json waits its bound; real I/O runs between them, so advance the
      // clock past the bound again and again until the fix settles.
      let settled = false;
      void fixing.finally(() => (settled = true));
      while (!settled) {
        await new Promise((resolve) => setImmediate(resolve));
        await vi.advanceTimersByTimeAsync(SYNCED_SIDECAR_READ_TIMEOUT_MS + 1);
      }
      const report = await fixing;
      // Only the record the provider never delivers is unreadable; the others read normally.
      expect(report.counts["unreadable-record"]).toBe(1);
      expect(report.remaining.filter((r) => r.kind === "unreadable-record")).toEqual([
        expect.objectContaining({ path: ".kaipu/Clip.json" }),
      ]);
      // A plain read would have delivered it: the record was never read except through the vault.
      // Exactly the three scans that read records ask for it, once each.
      expect(asked.filter((path) => path.endsWith("Clip.json"))).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a scan past its reads deadline reports the records it did not read unreadable, and asks the provider for none", async () => {
    directory = await makeVault({
      "Clip.mp4": "video",
      ".kaipu/Clip.json": sidecar({ assetId: "a-1", title: "Clip", createdAt: T0 }),
      ".kaipu/Dead.json": sidecar({ assetId: "a-2", title: "Dead", createdAt: T0 }),
    });
    const asked: string[] = [];
    const reader: VaultReader = {
      readText: (path) => {
        asked.push(path);
        return readFile(path, "utf-8");
      },
    };
    const vault = new LibraryVault(directory, "ws-1", reader, async () => new Set<string>());

    const late = await scanVault({
      directory,
      vault,
      cloud: "unknown",
      readsDeadline: Date.now() - 1,
    });

    expect(asked).toEqual([]);
    expect(
      late.findings
        .filter((f) => f.kind === "unreadable-record")
        .map((f) => f.path)
        .sort(),
    ).toEqual([".kaipu/Clip.json", ".kaipu/Dead.json"]);
    expect(late.findings.every((f) => !f.fixable)).toBe(true);
  });
});

describe("fixVault on a plain workspace keeps its own path to an identity (NIW2-912)", () => {
  it("retitling and renaming an identity-less record never calls mintIdentity: describe gives the identity", async () => {
    directory = await makeVault({
      "recording-2026-10-30-00-57-30.mp4": "video-a",
      ".kaipu/recording-2026-10-30-00-57-30.json": sidecar({ createdAt: T0 }),
      "Wrong Name.mp4": "video-b",
      ".kaipu/Wrong Name.json": sidecar({ title: "Right Name", createdAt: T0 }),
    });
    const vault = new LibraryVault(directory, "ws-1");
    const mint = vi.spyOn(vault, "mintIdentity");

    const report = await fixVault(directory, {
      cloud: "unknown",
      vault,
      retry: noWait,
      now: () => T0 + 60_000,
    });

    expect(report.failed).toEqual([]);
    expect(report.fixed).toBe(2);
    expect(mint).not.toHaveBeenCalled();
    const files = await listFiles(directory);
    expect(files).toContain("Right Name.mp4");
    for (const item of await vault.list()) expect(item.assetId).toEqual(expect.any(String));
  });
});
