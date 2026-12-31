#!/usr/bin/env bun
/**
 * The security gate CI runs on pull requests from forks (deployment/pr-checks): it rejects
 * content a reviewer cannot see or can misread, and settings that would hand secrets to
 * untrusted code.
 *
 *   bun scripts/security-gate.ts                    every tracked file
 *   bun scripts/security-gate.ts --base <commit>    only the entries changed from <commit>
 *   bun scripts/security-gate.ts --files <path>...  only these tracked files
 *
 * With any of those:
 *
 *   --root <dir>             check this checkout instead of the script's own, reading it only as data
 *
 * On a pull request from a fork CI runs the base commit's copy of this script against the
 * pull request tree, so it imports only built-ins and runs nothing from the checkout. It must
 * keep working on the Bun version CI pins with no install; do not use Bun.YAML, which may not
 * exist there.
 *
 * The hidden-character, lookalike-letter, symlink/submodule and workflow-trigger checks only
 * cover the selected entries. Changed files that decide what CI runs are printed as warnings,
 * never as failures. Exit 0: clean. Exit 1: problems, one per line. Exit 2: it could not run.
 *
 * A string that needs one of these characters writes it as an escape (`"\u200b"`), which is
 * visible in a diff.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";

export interface Problem {
  path: string;
  line?: number;
  column?: number;
  message: string;
}

export interface IndexEntry {
  mode: string;
  path: string;
  invalidUtf8?: boolean;
}

export interface GateResult {
  problems: Problem[];
  warnings: string[];
  scanned: number;
}

const CODE_FILE =
  /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|sh|py|yml|yaml|json|jsonc|swift|ps1|patch|nsh|html|css|svg|npmrc|astro|toml)$/i;
const CODE_DIR = /^(?:bin|\.husky)\//;
/** Files with no code extension that tooling still reads. */
const CODE_NAME =
  /(^|\/)(?:(?:[^/]*\.)?[Dd]ockerfile(?:\.[^/]*)?|(?:GNU)?[Mm]akefile|bun\.lock|CODEOWNERS|\.git(?:attributes|modules|ignore)|\.dockerignore)$/;
/** Binary files that may contain a NUL byte; nothing else is skipped on a NUL byte. */
const BINARY_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".bmp",
  ".avif",
  ".tif",
  ".tiff",
  ".icns",
  ".icc",
  ".mp4",
  ".webm",
  ".woff",
  ".woff2",
  ".ttf",
  ".ttc",
  ".otf",
  ".eot",
]);

const SUSPECT = /[^\t\n\r -~]/gu;
const MARKDOWN_FILE = /\.(md|mdx)$/i;
/** Default_Ignorable covers zero-width characters, bidi marks, tag characters and invisible fillers. */
const HIDDEN = /[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Zl}\p{Zp}]/u;
const CONTROL = /\p{Cc}/u;
const UNUSUAL_SPACE = /[\p{Zs}\u2800]/u;
const VARIATION_SELECTOR = /[\u{fe00}-\u{fe0f}\u{e0100}-\u{e01ef}]/u;
const EMOJI_BASE = /\p{Extended_Pictographic}$/u;
const LETTER_OR_MARK = /[\p{L}\p{M}]/u;

const LATIN = /\p{Script=Latin}/u;
const CYRILLIC = /\p{Script=Cyrillic}/u;
const GREEK = /\p{Script=Greek}/u;
const ALLOWED_OTHER_SCRIPTS =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const FULLWIDTH_LETTER = /[\uff21-\uff3a\uff41-\uff5a]/u;
/** Mathematical alphanumeric symbols can pass for plain Latin letters. */
const STYLED_LETTER = /[\u{1d400}-\u{1d7ff}]/u;
/** Greek letters whose glyph is a Latin letter (or close enough to fool a reader). */
const GREEK_LOOKALIKE =
  /[\u0391\u0392\u0395\u0396\u0397\u0399\u039a\u039c\u039d\u039f\u03a1\u03a4\u03a5\u03a7\u03b9\u03ba\u03bd\u03bf\u03c1\u03c4\u03c5\u03c7]/u;

const CI_DECIDING_PATHS = [
  /^\.github\//,
  /^scripts\//,
  /^apps\/[^/]+\/scripts\//,
  /^patches\//,
  /(^|\/)package\.json$/,
  /(^|\/)bun\.lock$/,
  /(^|\/)bunfig\.toml$/,
  /(^|\/)turbo\.json$/,
  /(^|\/)wrangler\.(?:jsonc?|toml)$/,
  /(^|\/)tsconfig[^/]*\.json$/,
  /(^|\/)\.npmrc$/,
  /(^|\/)\.gitattributes$/,
  /(^|\/)\.gitmodules$/,
  /(^|\/)(?:\.oxlintrc\.json|oxlint\.jsonc?|oxlint\.config\.[cm]?[jt]s|\.oxfmtrc\.json|oxfmt\.jsonc?|oxfmt\.config\.[cm]?[jt]s|\.eslintrc(?:\.[^/]+)?|eslint\.config\.[cm]?[jt]s|\.prettierrc(?:\.[^/]+)?|prettier\.config\.[cm]?[jt]s|biome\.jsonc?|\.stylelintrc(?:\.[^/]+)?|stylelint\.config\.[cm]?[jt]s)$/,
  /(^|\/)(?:(?:vite|vitest|astro|electron\.vite)\.config\.[cm]?[jt]s|vitest[^/]*\.config\.[cm]?[jt]s|vitest\.workspace\.[cm]?[jt]s|playwright\.config\.[cm]?[jt]s|jest\.config\.[cm]?[jt]s|cypress\.config\.[cm]?[jt]s|karma\.config\.[cm]?[jt]s)$/,
];

/** True when a changed path decides what CI runs, so a reviewer should read it closely. */
export function decidesWhatCiRuns(path: string): boolean {
  return CI_DECIDING_PATHS.some((pattern) => pattern.test(path));
}

function isCodeFile(path: string, text: string): boolean {
  return (
    CODE_FILE.test(path) || CODE_DIR.test(path) || CODE_NAME.test(path) || text.startsWith("#!")
  );
}

function insideEmojiZwj(text: string, at: number): boolean {
  const before = Array.from(text.slice(0, at));
  let i = before.length - 1;
  while (i >= 0 && /[\u{fe0f}\u{1f3fb}-\u{1f3ff}]/u.test(before[i]!)) i--;
  const previous = before[i];
  const next = Array.from(text.slice(at + 1))[0];
  return (
    previous !== undefined &&
    next !== undefined &&
    EMOJI_BASE.test(previous) &&
    EMOJI_BASE.test(next)
  );
}

function lookalikeProblem(char: string): string | undefined {
  if (CYRILLIC.test(char)) return "Cyrillic letter in code (it can pass for a Latin one)";
  if (FULLWIDTH_LETTER.test(char)) return "fullwidth letter in code (it can pass for a Latin one)";
  if (STYLED_LETTER.test(char))
    return "styled mathematical letter in code (it can pass for a Latin one)";
  if (GREEK.test(char)) {
    if (GREEK_LOOKALIKE.test(char)) return "Greek letter in code that can pass for a Latin one";
    // Non-lookalike Greek stays allowed for math (sigma, epsilon, delta, and the rest).
    return undefined;
  }
  if (LATIN.test(char)) return undefined;
  // Han, Hangul and Kana are localized product data (the Korean, Japanese and Chinese
  // AM/PM labels in the library). They do not pass for Latin.
  if (ALLOWED_OTHER_SCRIPTS.test(char)) return undefined;
  if (/\p{L}/u.test(char)) return "letter outside the allowed scripts in code";
  return "non-ASCII combining mark in code";
}

/** What is wrong with one non-printable or non-ASCII character, or undefined when it is allowed there. */
function characterProblem(
  char: string,
  before: string,
  after: string,
  text: string,
  at: number,
  path: string,
  code: boolean,
): string | undefined {
  if (CONTROL.test(char)) return "control character";
  if (UNUSUAL_SPACE.test(char))
    return char === "\u2800"
      ? "Braille blank character that looks like a space"
      : "unusual space character";
  if (char === "\u200d" && MARKDOWN_FILE.test(path) && insideEmojiZwj(text, at)) return undefined;
  if (VARIATION_SELECTOR.test(char)) {
    // U+FE0F after an emoji only asks for its colour form; anywhere else a selector is invisible data.
    const emoji = char === "\u{fe0f}" && EMOJI_BASE.test(before);
    return !emoji ? "variation selector that does not follow an emoji" : undefined;
  }
  if (HIDDEN.test(char)) return "invisible or text-direction character";
  // U+2139 (the "information" emoji) is a letter to Unicode.
  if (!code || !LETTER_OR_MARK.test(char) || EMOJI_BASE.test(char)) return undefined;
  return lookalikeProblem(char);
}

export function scanText(path: string, text: string): Problem[] {
  const code = isCodeFile(path, text);
  const problems: Problem[] = [];
  let line = 1;
  let lineStart = 0;
  for (const match of text.matchAll(SUSPECT)) {
    const at = match.index;
    const before = text.slice(Math.max(0, at - 2), at);
    const after = text.slice(at + 1, at + 3);
    const message = characterProblem(match[0], before, after, text, at, path, code);
    if (!message) continue;
    for (
      let next = text.indexOf("\n", lineStart);
      next !== -1 && next < at;
      next = text.indexOf("\n", lineStart)
    ) {
      line++;
      lineStart = next + 1;
    }
    const hex = match[0].codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0");
    problems.push({ path, line, column: at - lineStart + 1, message: `U+${hex} ${message}` });
  }
  return problems;
}

export function scanFile(
  path: string,
  bytes: Uint8Array,
  addedLines?: ReadonlySet<number>,
): Problem[] {
  if (BINARY_EXTENSIONS.has(extname(path).toLowerCase()) && bytes.includes(0)) return [];
  let text: string;
  try {
    // ignoreBOM keeps a byte order mark in the text, so the scan sees it.
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return [{ path, message: "not valid UTF-8, so it cannot be checked" }];
  }
  const problems = scanText(path, text);
  if (!addedLines) return problems;
  return problems.filter((problem) => problem.line === undefined || addedLines.has(problem.line));
}

function decodePathBytes(bytes: Uint8Array): { path: string; valid: boolean } {
  try {
    return {
      path: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
      valid: true,
    };
  } catch {
    return { path: new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes), valid: false };
  }
}

/** Entries of `git ls-files -s -z`: `<mode> <object> <stage>\t<path>`. */
export function parseIndex(output: string | Uint8Array): IndexEntry[] {
  if (typeof output === "string") {
    return output
      .split("\0")
      .filter(Boolean)
      .map((record) => ({
        mode: record.slice(0, record.indexOf(" ")),
        path: record.slice(record.indexOf("\t") + 1),
      }));
  }
  const entries: IndexEntry[] = [];
  let start = 0;
  for (let end = 0; end <= output.length; end++) {
    if (end < output.length && output[end] !== 0) continue;
    if (end > start) {
      const record = output.subarray(start, end);
      const space = record.indexOf(0x20);
      const tab = record.indexOf(0x09);
      const mode = new TextDecoder().decode(record.subarray(0, space));
      const { path, valid } = decodePathBytes(record.subarray(tab + 1));
      entries.push(valid ? { mode, path } : { mode, path, invalidUtf8: true });
    }
    start = end + 1;
  }
  return entries;
}

const isRegular = (entry: IndexEntry) => entry.mode === "100644" || entry.mode === "100755";

const PATH_PROBLEMS: Array<[RegExp, string]> = [
  [/\uFFFD/, "file path contains U+FFFD"],
  [/\n/, "file path contains a newline"],
  [/\r/, "file path contains a carriage return"],
  [/\t/, "file path contains a tab"],
];

export function checkIndex(entries: IndexEntry[]): Problem[] {
  const kinds: Record<string, string> = { "120000": "symlink", "160000": "submodule" };
  return entries.flatMap((entry) => [
    ...(entry.invalidUtf8
      ? [{ path: entry.path, message: "file path is not valid UTF-8" }]
      : PATH_PROBLEMS.filter(([pattern]) => pattern.test(entry.path)).map(([, message]) => ({
          path: entry.path,
          message,
        }))),
    ...(isRegular(entry)
      ? []
      : [
          {
            path: entry.path,
            message: `${kinds[entry.mode] ?? "not a regular file"} (mode ${entry.mode})`,
          },
        ]),
    ...scanText(entry.path, entry.path).map(({ path, message }) => ({
      path,
      message: `file name has ${message}`,
    })),
  ]);
}

const WORKFLOW_FILE = /^\.github\/workflows\/[^/]+\.ya?ml$/i;
const FORBIDDEN_TRIGGERS = ["pull_request_target", "workflow_run"];

function decodeYamlEscapes(text: string): string {
  return text.replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8})/g, (match, group) => {
    const value = parseInt(group.slice(1), 16);
    if (group[0] === "U") {
      if (value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff)) return match;
      return String.fromCodePoint(value);
    }
    return String.fromCharCode(value);
  });
}

function hasMultipleDocuments(text: string): boolean {
  let seenContent = false;
  let started = false;
  let ended = false;
  for (const rawLine of text.split("\n")) {
    const line = rawLine.replace(/\r$/, "");
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    if (/^---(?:\s|$)/.test(line)) {
      if (seenContent || started || ended) return true;
      started = true;
      const rest = line.slice(3).trim();
      if (rest !== "" && !rest.startsWith("#")) seenContent = true;
      continue;
    }
    if (/^\.\.\.(?:\s|$)/.test(line)) {
      if (ended) return true;
      ended = true;
      continue;
    }
    if (ended) return true;
    seenContent = true;
  }
  return false;
}

export function checkWorkflow(path: string, text: string): Problem[] {
  const problems: Problem[] = [];
  if (/\r(?!\n)/.test(text)) {
    problems.push({ path, message: "bare carriage return in workflow" });
  }
  if (hasMultipleDocuments(text)) {
    problems.push({ path, message: "multi-document YAML workflow is not allowed" });
  }
  const joined = text.replace(/\\\r?\n[ \t]*/g, "");
  const decoded = decodeYamlEscapes(joined);
  if (text.includes("!!") || decoded.includes("!!")) {
    problems.push({ path, message: "YAML tags (!!) are not allowed in a workflow" });
  }
  const lower = decoded.toLowerCase();
  const rawLower = text.toLowerCase();
  for (const trigger of FORBIDDEN_TRIGGERS) {
    if (lower.includes(trigger)) {
      const at = rawLower.indexOf(trigger);
      const line = at === -1 ? undefined : text.slice(0, at).split("\n").length;
      problems.push({
        path,
        ...(line !== undefined ? { line } : {}),
        message: `${trigger} runs with this repository's secrets on untrusted input`,
      });
    }
  }
  return problems;
}

/** Printable ASCII only: a hostile file or rule name must not write to the CI log. */
const printable = (text: string) =>
  text.replace(/[^ -~]/gu, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`);

/** `path:line:column: message`. */
export function format({ path, line, column, message }: Problem): string {
  const place = [printable(path), line, column].filter((p) => p !== undefined);
  return `${place.join(":")}: ${message}`;
}

/** A forge accepts files up to 100 MB, and a diff prints the old and the new content. */
const MAX_GIT_OUTPUT = 512 * 1024 * 1024;

function gitBuffer(root: string, args: string[]): Buffer {
  const out = spawnSync("git", args, { cwd: root, maxBuffer: MAX_GIT_OUTPUT });
  if (out.status !== 0) {
    const stderr = out.stderr ? new TextDecoder().decode(out.stderr).trim() : "";
    throw new Error(`git ${args[0]} failed: ${stderr || out.error?.message}`);
  }
  return out.stdout as Buffer;
}

const USAGE = "usage: security-gate.ts [--root <dir>] [--base <commit> | --files <path>...]";

function splitNul(output: Buffer): string[] {
  const paths: string[] = [];
  let start = 0;
  for (let end = 0; end <= output.length; end++) {
    if (end < output.length && output[end] !== 0) continue;
    if (end > start) paths.push(decodePathBytes(output.subarray(start, end)).path);
    start = end + 1;
  }
  return paths;
}

function diffPaths(root: string, base: string, includeDeleted: boolean): string[] {
  const args = ["diff", "--cached", "--name-only", "--no-renames", "-z"];
  if (!includeDeleted) args.push("--diff-filter=d");
  args.push(base, "--");
  return splitNul(gitBuffer(root, args));
}

/**
 * New-side line numbers added by the change from `base`, from the hunk headers of
 * `git diff -U0 --no-renames`. A moved or duplicated line is an added line; line text is
 * never compared, so a PR cannot reuse a line that already carries a hidden character.
 */
function addedLines(root: string, base: string, path: string): Set<number> {
  const out = spawnSync(
    "git",
    [
      "--literal-pathspecs",
      "diff",
      "--cached",
      // The pull request controls .gitattributes: without --text it can turn every hunk off.
      "--text",
      "--unified=0",
      "--no-renames",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      base,
      "--",
      path,
    ],
    { cwd: root, maxBuffer: MAX_GIT_OUTPUT },
  );
  if (out.status !== 0) {
    const stderr = out.stderr ? new TextDecoder().decode(out.stderr).trim() : "";
    throw new Error(`git diff failed: ${stderr || out.error?.message}`);
  }
  const text = new TextDecoder().decode(out.stdout as Buffer);
  const lines = new Set<number>();
  let inHunk = false;
  let nextNew = 0;
  for (const raw of text.split("\n")) {
    if (raw.startsWith("@@ ")) {
      const header = raw.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (header) {
        nextNew = Number(header[1]);
        inHunk = true;
      } else {
        inHunk = false;
      }
      continue;
    }
    if (raw.startsWith("diff --git ")) {
      inHunk = false;
      continue;
    }
    if (!inHunk) continue;
    if (raw.startsWith("+")) {
      lines.add(nextNew);
      nextNew++;
    } else if (raw.startsWith(" ")) {
      nextNew++;
    } else if (!raw.startsWith("-") && !raw.startsWith("\\")) {
      inHunk = false;
    }
  }
  return lines;
}

export function runGate(root: string, args: string[] = []): GateResult {
  const entries = parseIndex(gitBuffer(root, ["ls-files", "-s", "-z"]));
  if (entries.length === 0) throw new Error("git lists no tracked file");
  const byPath = new Map(entries.map((entry) => [entry.path, entry]));
  let base: string | undefined;
  let selected: string[] | undefined;
  let warningPaths: string[];
  if (args.length === 0) {
    warningPaths = [...byPath.keys()];
  } else if (args[0] === "--files" && args.length > 1) {
    selected = args.slice(1);
    const unknown = selected.filter((path) => !byPath.has(path));
    if (unknown.length > 0) throw new Error(`not a tracked file: ${unknown.join(", ")}`);
    warningPaths = selected;
  } else if (args[0] === "--base" && args.length === 2) {
    base = new TextDecoder()
      .decode(gitBuffer(root, ["rev-parse", "--verify", "--end-of-options", `${args[1]}^{commit}`]))
      .trim();
    selected = diffPaths(root, base, false);
    warningPaths = diffPaths(root, base, true);
    const unknown = selected.filter((path) => !byPath.has(path));
    if (unknown.length > 0) throw new Error(`not a tracked file: ${unknown.join(", ")}`);
  } else {
    throw new Error(USAGE);
  }
  const changed = selected ? new Set(selected) : undefined;
  const checkedEntries = changed ? entries.filter((entry) => changed.has(entry.path)) : entries;
  const missing: Problem[] = [];
  let paths: string[];
  if (selected) {
    paths = [];
    for (const path of new Set(selected)) {
      const entry = byPath.get(path);
      if (!entry || !isRegular(entry)) continue;
      // --base reads blobs, so what the checkout wrote to disk does not matter.
      if (base ? !entry.invalidUtf8 : existsSync(join(root, path))) paths.push(path);
      else if (!entry.invalidUtf8)
        missing.push({
          path,
          message: "changed file is missing from the checkout, so it cannot be checked",
        });
    }
  } else {
    paths = entries
      .filter((entry) => isRegular(entry) && existsSync(join(root, entry.path)))
      .map((entry) => entry.path);
  }
  // Under --base, judge the bytes git will merge: .gitattributes can rewrite the checked-out copy.
  const read = (path: string): Buffer =>
    base ? gitBuffer(root, ["cat-file", "blob", `:0:${path}`]) : readFileSync(join(root, path));
  const problems = [
    ...checkIndex(checkedEntries),
    ...missing,
    ...paths
      .filter((path) => WORKFLOW_FILE.test(path))
      .flatMap((path) => checkWorkflow(path, read(path).toString("utf8"))),
    ...paths.flatMap((path) =>
      scanFile(path, read(path), base ? addedLines(root, base, path) : undefined),
    ),
  ];
  const warnings = warningPaths.filter(decidesWhatCiRuns).sort();
  return { problems, warnings, scanned: paths.length };
}

const MAX_PRINTED = 100;

export function parseOptions(args: string[]): { root: string; rest: string[] } {
  const rest = [...args];
  const at = rest.indexOf("--root");
  if (at === -1) return { root: join(import.meta.dir, ".."), rest };
  const root = rest.splice(at, 2)[1];
  if (!root) throw new Error(USAGE);
  return { root, rest };
}

function main(args: string[]): number {
  try {
    const { root, rest } = parseOptions(args);
    const { problems, warnings, scanned } = runGate(root, rest);
    if (warnings.length > 0) {
      console.error("security gate: warning: changed files that decide what CI runs:");
      for (const path of warnings.slice(0, MAX_PRINTED)) console.error(`  ${printable(path)}`);
      if (warnings.length > MAX_PRINTED)
        console.error(`  ... and ${warnings.length - MAX_PRINTED} more`);
    }
    for (const problem of problems.slice(0, MAX_PRINTED)) console.error(format(problem));
    if (problems.length > MAX_PRINTED)
      console.error(`... and ${problems.length - MAX_PRINTED} more`);
    console.error(
      problems.length === 0
        ? `security gate: ok (${scanned} files)`
        : `security gate: ${problems.length} problem(s)`,
    );
    return problems.length === 0 ? 0 : 1;
  } catch (error) {
    console.error(`security gate: ${(error as Error).message}`);
    return 2;
  }
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
