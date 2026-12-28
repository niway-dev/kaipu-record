#!/usr/bin/env bun
/**
 * Collects raw and gzip bundle sizes for every shipped surface (deployment/pr-checks).
 *
 *   bun scripts/collect-bundle-metrics.ts \
 *     --electron apps/kaipu-record/out \
 *     --worker-api .bundle-out/worker-api \
 *     --worker-web .bundle-out/worker-web \
 *     --web-client apps/web-hono/dist/client \
 *     --out bundle-metrics.json --markdown bundle-metrics.md [--compare base.json]
 *
 * Hashed filenames are normalized (`index-BDdoD2bo.js` -> `index.js`) so entries match
 * across commits. Zero external dependencies: node:fs, node:path and node:zlib only.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, join, relative } from "node:path";
import { gzipSync } from "node:zlib";

export type SurfaceName = "electron" | "worker-api" | "worker-web" | "web-client";

export const SURFACES: readonly SurfaceName[] = [
  "electron",
  "worker-api",
  "worker-web",
  "web-client",
];

export interface FileMetric {
  surface: SurfaceName;
  path: string;
  rawBytes: number;
  gzipBytes: number;
}

export interface SurfaceMetrics {
  files: FileMetric[];
  rawBytes: number;
  gzipBytes: number;
}

export interface BundleMetrics {
  files: FileMetric[];
  surfaces: Partial<Record<SurfaceName, SurfaceMetrics>>;
  totals: { rawBytes: number; gzipBytes: number };
}

export interface MetricDelta {
  surface: SurfaceName;
  path: string;
  status: "added" | "removed" | "changed" | "unchanged";
  baseRawBytes: number | null;
  rawBytes: number | null;
  rawDelta: number;
  rawPercent: number | null;
  baseGzipBytes: number | null;
  gzipBytes: number | null;
  gzipDelta: number;
  gzipPercent: number | null;
}

export interface CompareResult {
  baseTotals: { rawBytes: number; gzipBytes: number };
  rawDelta: number;
  gzipDelta: number;
  deltas: MetricDelta[];
}

export interface CliOptions {
  electron?: string;
  workerApi?: string;
  workerWeb?: string;
  webClient?: string;
  out?: string;
  markdown?: string;
  compare?: string;
}

/** Bundle assets worth measuring; source maps and binary assets are not shipped JavaScript/CSS. */
const BUNDLE_EXTENSIONS = new Set([".js", ".mjs", ".cjs", ".css", ".html"]);

const HASHED_FILENAME = /^(.*)-([A-Za-z0-9_-]{8,})(\.[^.]+)$/;

/**
 * Strips a content hash before the extension: `index-BDdoD2bo.js` -> `index.js`,
 * `export-worker-BNk6bGd5.js` -> `export-worker.js`. A suffix with no digit or uppercase
 * letter (for example `my-component.js`) is a readable name, not a hash, and stays as-is.
 */
export function normalizeBundleName(name: string): string {
  const match = HASHED_FILENAME.exec(name);
  if (!match) return name;
  const hash = match[2]!;
  if (!/[A-Z0-9]/.test(hash)) return name;
  return `${match[1]!}${match[3]!}`;
}

/** Normalizes every path segment that is a filename while keeping directories intact. */
export function normalizeBundlePath(relativePath: string): string {
  return relativePath
    .split("/")
    .map((segment) => normalizeBundleName(segment))
    .join("/");
}

function walkFiles(root: string, dir = root, out: string[] = []): string[] {
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(root, full, out);
    } else if (entry.isFile()) {
      if (BUNDLE_EXTENSIONS.has(extname(entry.name))) out.push(full);
    }
  }
  return out;
}

/**
 * Merges entries that normalize to the same path. A Vite build can emit several chunks
 * with the same readable name and different hashes (`index-<hash>.js`); summing them keeps
 * one stable row per normalized path instead of duplicate keys whose order depends on the
 * hash.
 */
function aggregateFiles(files: FileMetric[]): FileMetric[] {
  const byKey = new Map<string, FileMetric>();
  for (const file of files) {
    const key = `${file.surface}:${file.path}`;
    const existing = byKey.get(key);
    if (existing) {
      existing.rawBytes += file.rawBytes;
      existing.gzipBytes += file.gzipBytes;
    } else {
      byKey.set(key, { ...file });
    }
  }
  return [...byKey.values()].sort(
    (a, b) =>
      SURFACES.indexOf(a.surface) - SURFACES.indexOf(b.surface) || a.path.localeCompare(b.path),
  );
}

/** Collects every bundle asset under one surface directory. Throws on a missing directory. */
export function collectSurface(surface: SurfaceName, dir: string): SurfaceMetrics {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    throw new Error(`--${surface} directory does not exist: ${dir}`);
  }
  const files = aggregateFiles(
    walkFiles(dir).map((full) => {
      const relativePath = normalizeBundlePath(relative(dir, full).split("\\").join("/"));
      const buffer = readFileSync(full);
      return {
        surface,
        path: relativePath,
        rawBytes: buffer.byteLength,
        gzipBytes: gzipSync(buffer, { level: 9 }).byteLength,
      };
    }),
  );
  return {
    files,
    rawBytes: files.reduce((sum, file) => sum + file.rawBytes, 0),
    gzipBytes: files.reduce((sum, file) => sum + file.gzipBytes, 0),
  };
}

export function collectBundleMetrics(dirs: Partial<Record<SurfaceName, string>>): BundleMetrics {
  const surfaces: Partial<Record<SurfaceName, SurfaceMetrics>> = {};
  const files: FileMetric[] = [];
  for (const surface of SURFACES) {
    const dir = dirs[surface];
    if (dir === undefined) continue;
    const metrics = collectSurface(surface, dir);
    surfaces[surface] = metrics;
    files.push(...metrics.files);
  }
  if (files.length === 0 && Object.keys(surfaces).length === 0) {
    throw new Error("at least one surface directory is required");
  }
  return {
    files,
    surfaces,
    totals: {
      rawBytes: Object.values(surfaces).reduce((sum, s) => sum + (s?.rawBytes ?? 0), 0),
      gzipBytes: Object.values(surfaces).reduce((sum, s) => sum + (s?.gzipBytes ?? 0), 0),
    },
  };
}

/** Validates a metrics JSON document (for example a `--compare` base file). */
export function parseMetrics(text: string): BundleMetrics {
  const raw = JSON.parse(text) as Partial<BundleMetrics>;
  if (!raw || !Array.isArray(raw.files)) {
    throw new Error("metrics JSON must contain a files array");
  }
  const files = aggregateFiles(
    raw.files.map((file) => {
      if (
        !file ||
        !SURFACES.includes(file.surface) ||
        typeof file.path !== "string" ||
        typeof file.rawBytes !== "number" ||
        typeof file.gzipBytes !== "number"
      ) {
        throw new Error("metrics JSON contains an invalid file entry");
      }
      return {
        surface: file.surface,
        path: file.path,
        rawBytes: file.rawBytes,
        gzipBytes: file.gzipBytes,
      };
    }),
  );
  const totals = {
    rawBytes: files.reduce((sum, file) => sum + file.rawBytes, 0),
    gzipBytes: files.reduce((sum, file) => sum + file.gzipBytes, 0),
  };
  return { files, surfaces: raw.surfaces ?? {}, totals };
}

const keyOf = (file: Pick<FileMetric, "surface" | "path">): string =>
  `${file.surface}:${file.path}`;

function percentDelta(delta: number, base: number | null): number | null {
  if (base === null) return null;
  if (base === 0) return delta === 0 ? 0 : null;
  return (delta / base) * 100;
}

export function compareMetrics(base: BundleMetrics, current: BundleMetrics): CompareResult {
  const baseByKey = new Map(base.files.map((file) => [keyOf(file), file]));
  const currentByKey = new Map(current.files.map((file) => [keyOf(file), file]));
  const keys = new Set([...baseByKey.keys(), ...currentByKey.keys()]);
  const deltas: MetricDelta[] = [...keys]
    .map((key) => {
      const before = baseByKey.get(key);
      const after = currentByKey.get(key);
      const surface = (after ?? before)!.surface;
      const path = (after ?? before)!.path;
      const rawDelta = (after?.rawBytes ?? 0) - (before?.rawBytes ?? 0);
      const gzipDelta = (after?.gzipBytes ?? 0) - (before?.gzipBytes ?? 0);
      const status: MetricDelta["status"] = !before
        ? "added"
        : !after
          ? "removed"
          : rawDelta !== 0 || gzipDelta !== 0
            ? "changed"
            : "unchanged";
      return {
        surface,
        path,
        status,
        baseRawBytes: before?.rawBytes ?? null,
        rawBytes: after?.rawBytes ?? null,
        rawDelta,
        rawPercent: percentDelta(rawDelta, before?.rawBytes ?? null),
        baseGzipBytes: before?.gzipBytes ?? null,
        gzipBytes: after?.gzipBytes ?? null,
        gzipDelta,
        gzipPercent: percentDelta(gzipDelta, before?.gzipBytes ?? null),
      };
    })
    .sort(
      (a, b) =>
        SURFACES.indexOf(a.surface) - SURFACES.indexOf(b.surface) || a.path.localeCompare(b.path),
    );
  return {
    baseTotals: base.totals,
    rawDelta: current.totals.rawBytes - base.totals.rawBytes,
    gzipDelta: current.totals.gzipBytes - base.totals.gzipBytes,
    deltas,
  };
}

const formatBytes = (bytes: number): string => bytes.toLocaleString("en-US");

export function formatSignedBytes(delta: number): string {
  if (delta === 0) return "0";
  return `${delta > 0 ? "+" : "-"}${formatBytes(Math.abs(delta))}`;
}

export function formatPercent(percent: number | null, status: MetricDelta["status"]): string {
  if (status === "added") return "new";
  if (status === "removed") return "removed";
  if (percent === null) return "n/a";
  if (percent === 0) return "0.0%";
  return `${percent > 0 ? "+" : "-"}${Math.abs(percent).toFixed(1)}%`;
}

function formatPercentDelta(percent: number | null): string {
  if (percent === null) return "n/a";
  if (percent === 0) return "0.0%";
  return `${percent > 0 ? "+" : "-"}${Math.abs(percent).toFixed(1)}%`;
}

export function renderMarkdown(metrics: BundleMetrics, compare?: CompareResult): string {
  const lines: string[] = [
    "### Bundle size",
    "",
    "| Surface | File | Raw (B) | Gzip (B) |",
    "| --- | --- | ---: | ---: |",
  ];
  for (const surface of SURFACES) {
    const files = metrics.files.filter((file) => file.surface === surface);
    if (files.length === 0) continue;
    for (const file of files) {
      lines.push(
        `| ${file.surface} | ${file.path} | ${formatBytes(file.rawBytes)} | ${formatBytes(file.gzipBytes)} |`,
      );
    }
    lines.push(
      `| **${surface} subtotal** | | **${formatBytes(files.reduce((sum, file) => sum + file.rawBytes, 0))}** | **${formatBytes(files.reduce((sum, file) => sum + file.gzipBytes, 0))}** |`,
    );
  }
  lines.push(
    `| **Total** | | **${formatBytes(metrics.totals.rawBytes)}** | **${formatBytes(metrics.totals.gzipBytes)}** |`,
  );

  if (compare) {
    const changed = compare.deltas.filter((delta) => delta.status !== "unchanged");
    lines.push("", "### Bundle size vs base", "");
    if (changed.length === 0) {
      lines.push("No bundle size changes.");
    } else {
      lines.push(
        "| Surface | File | Status | Raw Δ (B) | Raw % | Gzip Δ (B) | Gzip % |",
        "| --- | --- | --- | ---: | ---: | ---: | ---: |",
      );
      for (const delta of changed) {
        lines.push(
          `| ${delta.surface} | ${delta.path} | ${delta.status} | ${formatSignedBytes(delta.rawDelta)} | ${formatPercent(delta.rawPercent, delta.status)} | ${formatSignedBytes(delta.gzipDelta)} | ${formatPercent(delta.gzipPercent, delta.status)} |`,
        );
      }
    }
    lines.push(
      "",
      `Total delta: **${formatSignedBytes(compare.rawDelta)} B raw** (${formatPercentDelta(compare.baseTotals.rawBytes === 0 ? null : (compare.rawDelta / compare.baseTotals.rawBytes) * 100)}), **${formatSignedBytes(compare.gzipDelta)} B gzip** (${formatPercentDelta(compare.baseTotals.gzipBytes === 0 ? null : (compare.gzipDelta / compare.baseTotals.gzipBytes) * 100)}).`,
    );
  }
  return `${lines.join("\n")}\n`;
}

const FLAG_TO_OPTION: Record<string, keyof CliOptions> = {
  "--electron": "electron",
  "--worker-api": "workerApi",
  "--worker-web": "workerWeb",
  "--web-client": "webClient",
  "--out": "out",
  "--markdown": "markdown",
  "--compare": "compare",
};

export function parseCliArgs(args: string[]): CliOptions {
  const options: CliOptions = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    let flag = arg;
    let value: string | undefined;
    const equals = arg.indexOf("=");
    if (arg.startsWith("--") && equals > 0) {
      flag = arg.slice(0, equals);
      value = arg.slice(equals + 1);
    }
    const key = FLAG_TO_OPTION[flag];
    if (!key) throw new Error(`unknown argument: ${arg}`);
    if (value === undefined) {
      value = args[++i];
      if (value === undefined || value.startsWith("--")) {
        throw new Error(`${flag} requires a value`);
      }
    }
    if (value === "") throw new Error(`${flag} requires a value`);
    options[key] = value;
  }
  if (!options.electron && !options.workerApi && !options.workerWeb && !options.webClient) {
    throw new Error(
      "at least one of --electron, --worker-api, --worker-web or --web-client is required",
    );
  }
  return options;
}

function writeOutput(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

export function run(args: string[]): string {
  const options = parseCliArgs(args);
  const metrics = collectBundleMetrics({
    electron: options.electron,
    "worker-api": options.workerApi,
    "worker-web": options.workerWeb,
    "web-client": options.webClient,
  });
  const compare =
    options.compare !== undefined
      ? compareMetrics(parseMetrics(readFileSync(options.compare, "utf8")), metrics)
      : undefined;
  const markdown = renderMarkdown(metrics, compare);
  if (options.out !== undefined) {
    const payload = compare ? { ...metrics, compare } : metrics;
    writeOutput(options.out, `${JSON.stringify(payload, null, 2)}\n`);
  }
  if (options.markdown !== undefined) writeOutput(options.markdown, markdown);
  return markdown;
}

function main(args: string[]): number {
  try {
    process.stdout.write(run(args));
    return 0;
  } catch (error) {
    console.error(`collect-bundle-metrics: ${(error as Error).message}`);
    return 1;
  }
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
