import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";
import {
  collectBundleMetrics,
  compareMetrics,
  formatPercent,
  formatSignedBytes,
  normalizeBundleName,
  normalizeBundlePath,
  parseCliArgs,
  parseMetrics,
  renderMarkdown,
} from "./collect-bundle-metrics";

const SCRIPT = join(import.meta.dir, "collect-bundle-metrics.ts");
const made: string[] = [];

const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "kaipu-bundle-metrics-"));
  made.push(dir);
  return dir;
};

const write = (root: string, path: string, content: string): string => {
  const full = join(root, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
  return full;
};

const gzipSize = (content: string): number =>
  gzipSync(Buffer.from(content), { level: 9 }).byteLength;

afterEach(() => {
  while (made.length > 0) rmSync(made.pop()!, { recursive: true, force: true });
});

describe("hash normalization", () => {
  test("strips content hashes while keeping the readable name and extension", () => {
    expect(normalizeBundleName("index-BDdoD2bo.js")).toBe("index.js");
    expect(normalizeBundleName("export-worker-BNk6bGd5.js")).toBe("export-worker.js");
    expect(normalizeBundleName("index-C1x2Y3z4.css")).toBe("index.css");
    expect(normalizeBundleName("gif-worker-ABCD1234.js")).toBe("gif-worker.js");
    expect(normalizeBundleName("chunk-aB3_d-9f.js")).toBe("chunk.js");
  });

  test("leaves unhashed names alone", () => {
    expect(normalizeBundleName("index.js")).toBe("index.js");
    expect(normalizeBundleName("my-component.js")).toBe("my-component.js");
    expect(normalizeBundleName("worker-file.js")).toBe("worker-file.js");
    expect(normalizeBundleName("export-worker-v2-helper.js")).toBe("export-worker-v2-helper.js");
    expect(normalizeBundleName("step-1-overview.js")).toBe("step-1-overview.js");
    expect(normalizeBundleName("my-Icon-component.js")).toBe("my-Icon-component.js");
  });

  test("normalizes filenames inside nested paths only", () => {
    expect(normalizeBundlePath("renderer/assets/export-worker-BNk6bGd5.js")).toBe(
      "renderer/assets/export-worker.js",
    );
    expect(normalizeBundlePath("foo-Bar12345.d/index.js")).toBe("foo-Bar12345.d/index.js");
    expect(normalizeBundlePath("foo-Bar12345.d/index-BDdoD2bo.js")).toBe("foo-Bar12345.d/index.js");
  });
});

describe("collectBundleMetrics", () => {
  test("collects Electron main, preload and renderer bundles with raw and gzip bytes", () => {
    const out = tempDir();
    const main = "console.log('main');";
    const preload = "contextBridge.exposeInMainWorld('x', {});";
    const renderer = "export const renderer = 1;".repeat(40);
    const css = ".app { color: red; }".repeat(30);
    const worker = "onmessage = () => {};".repeat(20);
    write(out, "main/index.js", main);
    write(out, "preload/index.js", preload);
    write(out, "renderer/index.html", "<!doctype html><div id=root></div>");
    write(out, "renderer/assets/index-BDdoD2bo.js", renderer);
    write(out, "renderer/assets/index-C1x2Y3z4.css", css);
    write(out, "renderer/assets/export-worker-BNk6bGd5.js", worker);
    write(out, "renderer/assets/index-BDdoD2bo.js.map", "ignored map");
    write(out, "renderer/assets/logo-AbCd1234.png", "ignored binary");

    const metrics = collectBundleMetrics({ electron: out });
    const electron = metrics.surfaces.electron!;
    expect(electron.files.map((file) => file.path)).toEqual([
      "main/index.js",
      "preload/index.js",
      "renderer/assets/export-worker.js",
      "renderer/assets/index.css",
      "renderer/assets/index.js",
      "renderer/index.html",
    ]);
    expect(electron.files.every((file) => file.surface === "electron")).toBe(true);
    const rendererFile = electron.files.find((file) => file.path === "renderer/assets/index.js")!;
    expect(rendererFile.rawBytes).toBe(Buffer.byteLength(renderer));
    expect(rendererFile.gzipBytes).toBe(gzipSize(renderer));
    expect(electron.rawBytes).toBe(
      Buffer.byteLength(main) +
        Buffer.byteLength(preload) +
        Buffer.byteLength(renderer) +
        Buffer.byteLength(css) +
        Buffer.byteLength(worker) +
        Buffer.byteLength("<!doctype html><div id=root></div>"),
    );
    expect(metrics.totals.rawBytes).toBe(electron.rawBytes);
    expect(metrics.totals.gzipBytes).toBe(electron.gzipBytes);
  });

  test("collects Worker bundles and the web browser client separately", () => {
    const workerApi = tempDir();
    const workerWeb = tempDir();
    const webClient = tempDir();
    write(workerApi, "index.js", "export default { fetch() {} };".repeat(10));
    write(workerWeb, "index.js", "export default { fetch() { return new Response('ok'); } };");
    write(
      webClient,
      "index.html",
      '<!doctype html><script src="/assets/index-abcDEF12.js"></script>',
    );
    write(webClient, "assets/index-abcDEF12.js", "console.log('client');".repeat(25));
    write(webClient, "assets/styles-1234abcd.css", "body { margin: 0; }".repeat(10));

    const metrics = collectBundleMetrics({
      "worker-api": workerApi,
      "worker-web": workerWeb,
      "web-client": webClient,
    });
    expect(Object.keys(metrics.surfaces)).toEqual(["worker-api", "worker-web", "web-client"]);
    expect(metrics.surfaces["worker-api"]!.files.map((f) => f.path)).toEqual(["index.js"]);
    expect(metrics.surfaces["worker-web"]!.files.map((f) => f.path)).toEqual(["index.js"]);
    expect(metrics.surfaces["web-client"]!.files.map((f) => f.path)).toEqual([
      "assets/index.js",
      "assets/styles.css",
      "index.html",
    ]);
    expect(metrics.totals.rawBytes).toBe(
      metrics.surfaces["worker-api"]!.rawBytes +
        metrics.surfaces["worker-web"]!.rawBytes +
        metrics.surfaces["web-client"]!.rawBytes,
    );
    expect(metrics.totals.gzipBytes).toBe(
      metrics.surfaces["worker-api"]!.gzipBytes +
        metrics.surfaces["worker-web"]!.gzipBytes +
        metrics.surfaces["web-client"]!.gzipBytes,
    );
  });

  test("keeps normalized keys stable when build hashes change", () => {
    const first = tempDir();
    const second = tempDir();
    write(first, "renderer/assets/export-worker-BNk6bGd5.js", "same content");
    write(second, "renderer/assets/export-worker-Z9y8X7w6.js", "same content");
    const a = collectBundleMetrics({ electron: first });
    const b = collectBundleMetrics({ electron: second });
    expect(a.files.map((f) => `${f.surface}:${f.path}`)).toEqual(
      b.files.map((f) => `${f.surface}:${f.path}`),
    );
    expect(a.files[0]!.rawBytes).toBe(b.files[0]!.rawBytes);
    expect(a.files[0]!.gzipBytes).toBe(b.files[0]!.gzipBytes);
  });

  test("orders files by code units, independently of locale", () => {
    const out = tempDir();
    write(out, "B.js", "b");
    write(out, "a.js", "a");
    write(out, "A.js", "A");
    const metrics = collectBundleMetrics({ electron: out });
    expect(metrics.files.map((file) => file.path)).toEqual(["A.js", "B.js", "a.js"]);
  });

  test("sums chunks that normalize to the same path", () => {
    const out = tempDir();
    const a = "chunk a".repeat(30);
    const b = "chunk b".repeat(45);
    write(out, "renderer/assets/index-AAAA1111.js", a);
    write(out, "renderer/assets/index-BBBB2222.js", b);
    const metrics = collectBundleMetrics({ electron: out });
    const files = metrics.files.filter((f) => f.path === "renderer/assets/index.js");
    expect(files).toHaveLength(1);
    expect(files[0]!.rawBytes).toBe(Buffer.byteLength(a) + Buffer.byteLength(b));
    expect(files[0]!.gzipBytes).toBe(gzipSize(a) + gzipSize(b));
  });

  test("throws for a missing surface directory", () => {
    expect(() => collectBundleMetrics({ electron: join(tempDir(), "does-not-exist") })).toThrow(
      "--electron directory does not exist",
    );
  });
});

describe("compareMetrics and markdown", () => {
  test("formats signed bytes and percent deltas", () => {
    expect(formatSignedBytes(0)).toBe("0");
    expect(formatSignedBytes(1234)).toBe("+1,234");
    expect(formatSignedBytes(-1234)).toBe("-1,234");
    expect(formatPercent(12.34, "changed")).toBe("+12.3%");
    expect(formatPercent(-5.5, "changed")).toBe("-5.5%");
    expect(formatPercent(0, "changed")).toBe("0.0%");
    expect(formatPercent(null, "added")).toBe("new");
    expect(formatPercent(null, "removed")).toBe("removed");
  });

  test("emits changed, added and removed entries against a base document", () => {
    const baseDir = tempDir();
    const currentDir = tempDir();
    const baseMain = "a".repeat(1000);
    const currentMain = `${baseMain}${"b".repeat(500)}`;
    write(baseDir, "main/index.js", baseMain);
    write(baseDir, "renderer/assets/old-chunk-AB12cd34.js", "old chunk");
    write(currentDir, "main/index.js", currentMain);
    write(currentDir, "renderer/assets/new-chunk-EF56gh78.js", "new chunk");
    write(currentDir, "preload/index.js", "preload");

    const base = parseMetrics(JSON.stringify(collectBundleMetrics({ electron: baseDir })));
    const current = collectBundleMetrics({ electron: currentDir });
    const compare = compareMetrics(base, current);
    const byPath = new Map(compare.deltas.map((delta) => [delta.path, delta]));

    expect(byPath.get("main/index.js")).toMatchObject({
      status: "changed",
      rawDelta: 500,
      baseRawBytes: 1000,
      rawBytes: 1500,
    });
    expect(byPath.get("main/index.js")!.gzipDelta).toBe(gzipSize(currentMain) - gzipSize(baseMain));
    expect(byPath.get("renderer/assets/new-chunk.js")).toMatchObject({
      status: "added",
      baseRawBytes: null,
      rawDelta: Buffer.byteLength("new chunk"),
    });
    expect(byPath.get("renderer/assets/old-chunk.js")).toMatchObject({
      status: "removed",
      rawBytes: null,
      rawDelta: -Buffer.byteLength("old chunk"),
    });
    expect(compare.rawDelta).toBe(current.totals.rawBytes - base.totals.rawBytes);

    const markdown = renderMarkdown(current, compare);
    expect(markdown).toContain("### Bundle size vs base");
    expect(markdown).toContain("| electron | main/index.js | changed | +500 | +50.0% |");
    expect(markdown).toContain(
      `| electron | renderer/assets/new-chunk.js | added | +${Buffer.byteLength("new chunk").toLocaleString("en-US")} | new |`,
    );
    expect(markdown).toContain("| electron | renderer/assets/old-chunk.js | removed |");
    expect(markdown).toContain("| removed |");
    expect(markdown).toMatch(/Total delta: \*\*[+-][\d,]+ B raw\*\*/);
  });
});

describe("CLI", () => {
  test("parses every flag and rejects missing values or unknown flags", () => {
    expect(
      parseCliArgs([
        "--electron",
        "out",
        "--worker-api",
        "api",
        "--worker-web",
        "web",
        "--web-client=client",
        "--out",
        "metrics.json",
        "--markdown",
        "metrics.md",
        "--compare",
        "base.json",
      ]),
    ).toEqual({
      electron: "out",
      workerApi: "api",
      workerWeb: "web",
      webClient: "client",
      out: "metrics.json",
      markdown: "metrics.md",
      compare: "base.json",
    });
    expect(() => parseCliArgs([])).toThrow("at least one of");
    expect(() => parseCliArgs(["--electron"])).toThrow("--electron requires a value");
    expect(() => parseCliArgs(["--electron", "out", "--wat", "x"])).toThrow(
      "unknown argument: --wat",
    );
  });

  test("writes JSON and Markdown, prints the table, and applies --compare", () => {
    const work = tempDir();
    const baseElectron = join(work, "base-electron");
    const currentElectron = join(work, "electron");
    write(baseElectron, "main/index.js", "console.log('base');".repeat(50));
    write(currentElectron, "main/index.js", "console.log('current');".repeat(60));
    write(currentElectron, "renderer/assets/export-worker-BNk6bGd5.js", "worker".repeat(100));

    const baseOut = join(work, "base.json");
    const baseRun = spawnSync(
      process.execPath,
      [SCRIPT, "--electron", baseElectron, "--out", baseOut],
      { encoding: "utf8" },
    );
    expect(baseRun.status).toBe(0);

    const outFile = join(work, "metrics", "bundle-metrics.json");
    const mdFile = join(work, "metrics", "bundle-metrics.md");
    const run = spawnSync(
      process.execPath,
      [
        SCRIPT,
        "--electron",
        currentElectron,
        "--out",
        outFile,
        "--markdown",
        mdFile,
        "--compare",
        baseOut,
      ],
      { encoding: "utf8" },
    );
    expect(run.status).toBe(0);
    const markdown = readFileSync(mdFile, "utf8");
    expect(run.stdout).toBe(markdown);
    expect(markdown).toContain("| electron | main/index.js |");
    expect(markdown).toContain("| electron | renderer/assets/export-worker.js |");
    expect(markdown).toContain("### Bundle size vs base");
    expect(markdown).toContain("| added |");

    const json = JSON.parse(readFileSync(outFile, "utf8"));
    expect(json.surfaces.electron.files).toHaveLength(2);
    expect(
      json.compare.deltas.find((d: { path: string }) => d.path === "main/index.js").status,
    ).toBe("changed");
    expect(
      json.compare.deltas.find(
        (d: { path: string }) => d.path === "renderer/assets/export-worker.js",
      ).status,
    ).toBe("added");
  });

  test("exits non-zero on a bad directory or malformed compare document", () => {
    const work = tempDir();
    const missing = spawnSync(process.execPath, [SCRIPT, "--electron", join(work, "missing")], {
      encoding: "utf8",
    });
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("directory does not exist");

    const dir = join(work, "electron");
    write(dir, "main/index.js", "x");
    const badCompare = write(work, "not-metrics.json", "{not json");
    const bad = spawnSync(process.execPath, [SCRIPT, "--electron", dir, "--compare", badCompare], {
      encoding: "utf8",
    });
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain("collect-bundle-metrics:");

    const malformed = write(work, "empty.json", '{"files": "nope"}');
    const malformedRun = spawnSync(
      process.execPath,
      [SCRIPT, "--electron", dir, "--compare", malformed],
      { encoding: "utf8" },
    );
    expect(malformedRun.status).toBe(1);
    expect(malformedRun.stderr).toContain("files array");
  });
});
