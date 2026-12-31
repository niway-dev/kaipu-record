#!/usr/bin/env bun
/**
 * Automated living-docs guardrail (wired into `verify:local` and `verify`).
 *
 * Enforces the `cs-document-feature` v2.0.0 contract across living docs under
 * `apps/documentation/src/content/docs/`:
 *   1. Line count <= 120 (`wc -l` semantics).
 *   2. Valid `YYYY-MM-DD` `lastVerified` calendar date in frontmatter.
 *   3. Non-empty `paths:` list in frontmatter where every path exists on disk.
 *   4. `architecture/index.mdx` keeps the `## Invariants` section referenced by CLAUDE.md.
 *   5. No active repo file links to the removed `/architecture/decisions/` directory.
 *
 * Run: bun scripts/check-feature-docs.ts
 */

import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "..");
const DOCS_ROOT = "apps/documentation/src/content/docs";
const MAX_LINES = 120;

const LIVING_DIRS = ["features", "desktop", "deployment", "testing"] as const;
const ARCHITECTURE_INDEX = `${DOCS_ROOT}/architecture/index.mdx`;

/** User-facing help docs in `features/` that are not technical living docs. */
const FEATURES_EXCEPTIONS = new Set(["use-one-library-on-several-macs.md"]);

/** Directories where every `.md`/`.mdx` (minus exceptions) must be a living doc. */
const REQUIRED_LIVING_DIRS = new Set<string>(["features", "deployment"]);

const SKIP_ADR_SCAN_FILES = new Set(["scripts/check-feature-docs.ts"]);
const STALE_ADR_NEEDLE = "architecture/decisions/";

interface ParsedFrontmatter {
  hasFrontmatter: boolean;
  hasLastVerifiedKey: boolean;
  lastVerified: string | null;
  hasPathsKey: boolean;
  paths: string[];
}

function countLines(content: string): number {
  if (content.length === 0) return 0;
  const newlines = content.split("\n").length - 1;
  return content.endsWith("\n") ? newlines : newlines + 1;
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function isValidIsoDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

function parseFrontmatter(content: string): ParsedFrontmatter {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content);
  if (!match) {
    return {
      hasFrontmatter: false,
      hasLastVerifiedKey: false,
      lastVerified: null,
      hasPathsKey: false,
      paths: [],
    };
  }

  const lines = match[1]!.split(/\r?\n/);
  let hasLastVerifiedKey = false;
  let lastVerified: string | null = null;
  let hasPathsKey = false;
  const paths: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const lvMatch = /^lastVerified:\s*(.*)$/.exec(line);
    if (lvMatch) {
      hasLastVerifiedKey = true;
      const raw = unquote(lvMatch[1]!);
      lastVerified = raw.length > 0 ? raw : null;
      continue;
    }

    const pathsMatch = /^paths:\s*(.*)$/.exec(line);
    if (pathsMatch) {
      hasPathsKey = true;
      const inline = pathsMatch[1]!.trim();
      if (inline.startsWith("[") && inline.endsWith("]")) {
        const inner = inline.slice(1, -1).trim();
        if (inner.length > 0) {
          for (const item of inner.split(",")) {
            const cleaned = unquote(item);
            if (cleaned.length > 0) paths.push(cleaned);
          }
        }
        continue;
      }
      for (let j = i + 1; j < lines.length; j++) {
        const nextLine = lines[j]!;
        if (/^\s*$/.test(nextLine)) continue;
        const itemMatch = /^\s+-\s+(.+)$/.exec(nextLine);
        if (itemMatch) {
          const cleaned = unquote(itemMatch[1]!);
          if (cleaned.length > 0) paths.push(cleaned);
          i = j;
        } else {
          break;
        }
      }
    }
  }

  return {
    hasFrontmatter: true,
    hasLastVerifiedKey,
    lastVerified,
    hasPathsKey,
    paths,
  };
}

function validateLivingDoc(relPath: string, content: string, failures: string[]): void {
  const lineCount = countLines(content);
  if (lineCount > MAX_LINES) {
    failures.push(`${relPath}: ${lineCount} lines exceeds the ${MAX_LINES}-line limit`);
  }

  const fm = parseFrontmatter(content);
  if (!fm.hasFrontmatter) {
    failures.push(`${relPath}: missing YAML frontmatter`);
    return;
  }

  if (!fm.lastVerified || !isValidIsoDate(fm.lastVerified)) {
    failures.push(
      `${relPath}: invalid or missing 'lastVerified' (expected valid YYYY-MM-DD, got ${JSON.stringify(fm.lastVerified)})`,
    );
  }

  if (!fm.hasPathsKey || fm.paths.length === 0) {
    failures.push(`${relPath}: missing or empty 'paths:' list in frontmatter`);
  } else {
    for (const entry of fm.paths) {
      const target = resolve(REPO_ROOT, entry);
      if (!existsSync(target)) {
        failures.push(`${relPath}: path in frontmatter does not exist on disk: ${entry}`);
      }
    }
  }
}

function scanStaleAdrLinks(failures: string[]): void {
  let grepOut = "";
  try {
    grepOut = execFileSync("git", ["grep", "-n", "-I", "-F", "--", STALE_ADR_NEEDLE], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch (err: unknown) {
    // Exit code 1 means zero matches (the happy path).
    const status = (err as { status?: number }).status;
    if (status !== 1) throw err;
  }

  for (const line of grepOut.split(/\r?\n/)) {
    if (!line) continue;
    const firstColon = line.indexOf(":");
    if (firstColon === -1) continue;
    const relFile = line.slice(0, firstColon);
    if (SKIP_ADR_SCAN_FILES.has(relFile) || relFile.startsWith(".dev-context/")) continue;
    const secondColon = line.indexOf(":", firstColon + 1);
    const lineNo = secondColon === -1 ? "?" : line.slice(firstColon + 1, secondColon);
    failures.push(`${relFile}:${lineNo}: stale reference to removed ${STALE_ADR_NEEDLE}`);
  }

  // Also scan untracked non-ignored files so newly created docs/code are checked before `git add`.
  const untracked = execFileSync("git", ["ls-files", "-z", "--others", "--exclude-standard"], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  })
    .split("\0")
    .filter(
      (file) =>
        file.length > 0 && !file.startsWith(".dev-context/") && !SKIP_ADR_SCAN_FILES.has(file),
    );

  for (const relFile of untracked) {
    const absFile = resolve(REPO_ROOT, relFile);
    let isRegularFile = false;
    try {
      isRegularFile = lstatSync(absFile).isFile();
    } catch {
      continue;
    }
    if (!isRegularFile) continue;
    const content = readFileSync(absFile, "utf8");
    if (!content.includes(STALE_ADR_NEEDLE)) continue;
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (lines[i]!.includes(STALE_ADR_NEEDLE)) {
        failures.push(`${relFile}:${i + 1}: stale reference to removed ${STALE_ADR_NEEDLE}`);
      }
    }
  }
}

const startedAt = performance.now();
const failures: string[] = [];
let checkedLivingDocs = 0;

for (const dir of LIVING_DIRS) {
  const absDir = resolve(REPO_ROOT, DOCS_ROOT, dir);
  if (!existsSync(absDir)) continue;

  const entries = readdirSync(absDir).sort();
  for (const name of entries) {
    if (!name.endsWith(".md") && !name.endsWith(".mdx")) continue;
    if (dir === "features" && FEATURES_EXCEPTIONS.has(name)) continue;

    const relPath = join(DOCS_ROOT, dir, name);
    const content = readFileSync(resolve(REPO_ROOT, relPath), "utf8");
    const fm = parseFrontmatter(content);
    const mustValidate = REQUIRED_LIVING_DIRS.has(dir) || fm.hasLastVerifiedKey || fm.hasPathsKey;

    if (!mustValidate) continue;

    checkedLivingDocs++;
    validateLivingDoc(relPath, content, failures);
  }
}

const archIndexAbs = resolve(REPO_ROOT, ARCHITECTURE_INDEX);
if (existsSync(archIndexAbs)) {
  const content = readFileSync(archIndexAbs, "utf8");
  checkedLivingDocs++;
  validateLivingDoc(ARCHITECTURE_INDEX, content, failures);
  if (!/^## Invariants\s*$/m.test(content)) {
    failures.push(`${ARCHITECTURE_INDEX}: missing required '## Invariants' heading`);
  }
} else {
  failures.push(`${ARCHITECTURE_INDEX}: file does not exist`);
}

scanStaleAdrLinks(failures);

const elapsedMs = Math.round(performance.now() - startedAt);
if (failures.length > 0) {
  for (const failure of failures) {
    console.error(`FAIL  ${failure}`);
  }
  console.error(`\n${failures.length} living-docs check(s) failed (${elapsedMs}ms).`);
  process.exit(1);
}

console.log(
  `Living docs check passed: ${checkedLivingDocs} docs validated, 0 stale ADR links (${elapsedMs}ms).`,
);
