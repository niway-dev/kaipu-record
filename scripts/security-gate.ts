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
}

export interface GateResult {
  problems: Problem[];
  warnings: string[];
  scanned: number;
}

const CODE_FILE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|sh|py|yml|yaml|json|toml)$/i;
const CODE_DIR = /^bin\//;
/** These types are binary: a NUL byte skips them instead of failing UTF-8 decoding. */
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
  ".icm",
  ".mp4",
  ".webm",
  ".mov",
  ".mp3",
  ".wav",
  ".m4a",
  ".ogg",
  ".wasm",
  ".sqlite",
  ".woff",
  ".woff2",
  ".ttf",
  ".ttc",
  ".otf",
  ".eot",
  ".pdf",
  ".zip",
  ".gz",
  ".dmg",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".node",
]);

const SUSPECT = /[^\t\n\r -~]/gu;
const MARKDOWN_FILE = /\.(md|mdx)$/i;
/** Default_Ignorable covers zero-width characters, bidi marks, tag characters and invisible fillers. */
const HIDDEN = /[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Zl}\p{Zp}]/u;
const CONTROL = /\p{Cc}/u;
const VARIATION_SELECTOR = /[\u{fe00}-\u{fe0f}\u{e0100}-\u{e01ef}]/u;
const EMOJI_BASE = /\p{Extended_Pictographic}$/u;
const LETTER_OR_MARK = /[\p{L}\p{M}]/u;

const CYRILLIC = /\p{Script=Cyrillic}/u;
const GREEK = /\p{Script=Greek}/u;
const LATIN = /\p{Script=Latin}/u;
const FULLWIDTH_LETTER = /[\uff21-\uff3a\uff41-\uff5a]/u;
/** Mathematical alphanumeric symbols can pass for plain Latin letters. */
const STYLED_LETTER = /[\u{1d400}-\u{1d7ff}]/u;
/**
 * Greek letters whose glyph is a Latin letter (or close enough to fool a reader). Lowercase
 * sigma, epsilon and delta are not here, so math and the Spanish copy stay editable.
 */
const GREEK_LOOKALIKE =
  /[\u0391\u0392\u0395\u0396\u0397\u0399\u039a\u039c\u039d\u039f\u03a1\u03a4\u03a5\u03a7\u03b9\u03ba\u03bd\u03bf\u03c1\u03c4\u03c5\u03c7]/u;

const CI_DECIDING_PATHS = [
  /^\.github\//,
  /^scripts\//,
  /^patches\//,
  /(^|\/)package\.json$/,
  /(^|\/)bun\.lock$/,
  /(^|\/)bunfig\.toml$/,
  /(^|\/)turbo\.json$/,
  /(^|\/)(?:\.oxlintrc\.json|oxlint\.jsonc?|oxlint\.config\.[cm]?[jt]s|\.oxfmtrc\.json|oxfmt\.jsonc?|oxfmt\.config\.[cm]?[jt]s|\.eslintrc(?:\.[^/]+)?|eslint\.config\.[cm]?[jt]s|\.prettierrc(?:\.[^/]+)?|prettier\.config\.[cm]?[jt]s|biome\.jsonc?|\.stylelintrc(?:\.[^/]+)?|stylelint\.config\.[cm]?[jt]s)$/,
  /(^|\/)(?:vitest\.config\.[cm]?[jt]s|vitest\.workspace\.[cm]?[jt]s|playwright\.config\.[cm]?[jt]s|jest\.config\.[cm]?[jt]s|cypress\.config\.[cm]?[jt]s|karma\.config\.[cm]?[jt]s)$/,
];

/** True when a changed path decides what CI runs, so a reviewer should read it closely. */
export function decidesWhatCiRuns(path: string): boolean {
  return CI_DECIDING_PATHS.some((pattern) => pattern.test(path));
}

function isCodeFile(path: string, text: string): boolean {
  return CODE_FILE.test(path) || CODE_DIR.test(path) || text.startsWith("#!");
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
  if (GREEK_LOOKALIKE.test(char)) return "Greek letter in code that can pass for a Latin one";
  if (STYLED_LETTER.test(char))
    return "styled mathematical letter in code (it can pass for a Latin one)";
  // Accented Latin is ordinary copy, non-lookalike Greek symbols (sigma, epsilon, delta)
  // belong in the editor math, and other scripts are localized product data (the Korean,
  // Japanese and Chinese AM/PM labels in the library). None of them pass for Latin.
  if (/\p{L}/u.test(char)) return undefined;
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

export function scanFile(path: string, bytes: Uint8Array): Problem[] {
  if (BINARY_EXTENSIONS.has(extname(path).toLowerCase()) && bytes.includes(0)) return [];
  let text: string;
  try {
    // ignoreBOM keeps a byte order mark in the text, so the scan sees it.
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return [{ path, message: "not valid UTF-8, so it cannot be checked" }];
  }
  return scanText(path, text);
}

/** Entries of `git ls-files -s -z`: `<mode> <object> <stage>\t<path>`. */
export function parseIndex(output: string): IndexEntry[] {
  return output
    .split("\0")
    .filter(Boolean)
    .map((record) => ({
      mode: record.slice(0, record.indexOf(" ")),
      path: record.slice(record.indexOf("\t") + 1),
    }));
}

const isRegular = (entry: IndexEntry) => entry.mode === "100644" || entry.mode === "100755";

export function checkIndex(entries: IndexEntry[]): Problem[] {
  const kinds: Record<string, string> = { "120000": "symlink", "160000": "submodule" };
  return entries.flatMap((entry) => [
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

/**
 * A line with YAML comments removed and double-quoted escapes decoded, so a quoted or escaped
 * key cannot hide a trigger. This is deliberately not a YAML parser: it needs no dependency and
 * works on the Bun version CI pins.
 */
function visibleYaml(line: string): string {
  let out = "";
  let i = 0;
  let quote: '"' | "'" | null = null;
  while (i < line.length) {
    const char = line[i]!;
    if (quote === "'") {
      if (char === "'") {
        if (line[i + 1] === "'") {
          out += "'";
          i += 2;
          continue;
        }
        quote = null;
      } else {
        out += char;
      }
      i++;
      continue;
    }
    if (quote === '"') {
      if (char === "\\") {
        const marker = line[i + 1];
        const hex = (start: number, length: number) =>
          new RegExp(`^[0-9a-fA-F]{${length}}$`).test(line.slice(start, start + length))
            ? parseInt(line.slice(start, start + length), 16)
            : undefined;
        if (marker === "x") {
          const value = hex(i + 2, 2);
          if (value !== undefined) {
            out += String.fromCharCode(value);
            i += 4;
            continue;
          }
        }
        if (marker === "u") {
          const value = hex(i + 2, 4);
          if (value !== undefined) {
            out += String.fromCharCode(value);
            i += 6;
            continue;
          }
        }
        if (marker === "U") {
          const value = hex(i + 2, 8);
          if (value !== undefined) {
            out += String.fromCodePoint(value);
            i += 10;
            continue;
          }
        }
        const simple: Record<string, string> = {
          n: "\n",
          t: "\t",
          r: "\r",
          '"': '"',
          "\\": "\\",
          "/": "/",
          " ": " ",
        };
        if (marker !== undefined && simple[marker] !== undefined) {
          out += simple[marker];
          i += 2;
          continue;
        }
        out += marker ?? "";
        i += 2;
        continue;
      }
      if (char === '"') quote = null;
      else out += char;
      i++;
      continue;
    }
    if (char === "#" && (i === 0 || /\s/.test(line[i - 1]!))) break;
    if (char === '"' || char === "'") {
      quote = char;
      i++;
      continue;
    }
    out += char;
    i++;
  }
  return out;
}

export function checkWorkflow(path: string, text: string): Problem[] {
  const problems: Problem[] = [];
  let seenContent = false;
  let multiDocument = false;
  text.split("\n").forEach((line, index) => {
    const visible = visibleYaml(line);
    const trimmed = visible.trim();
    if (trimmed === "") return;
    if (/^---\s*$/.test(trimmed)) {
      if (seenContent) multiDocument = true;
      return;
    }
    seenContent = true;
    for (const trigger of FORBIDDEN_TRIGGERS) {
      if (new RegExp(`(?<![A-Za-z0-9_-])${trigger}(?![A-Za-z0-9_-])`).test(visible)) {
        problems.push({
          path,
          line: index + 1,
          message: `${trigger} runs with this repository's secrets on untrusted input`,
        });
      }
    }
  });
  if (multiDocument)
    problems.push({ path, message: "multi-document YAML workflow is not allowed" });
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

function git(root: string, args: string[]): string {
  const out = spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (out.status !== 0)
    throw new Error(`git ${args[0]} failed: ${out.stderr?.trim() || out.error?.message}`);
  return out.stdout;
}

const USAGE = "usage: security-gate.ts [--root <dir>] [--base <commit> | --files <path>...]";

function diffPaths(root: string, baseArg: string, includeDeleted: boolean): string[] {
  const base = git(root, [
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${baseArg}^{commit}`,
  ]).trim();
  const args = ["diff", "--name-only", "--no-renames", "-z"];
  if (!includeDeleted) args.push("--diff-filter=d");
  args.push(base, "--");
  return git(root, args).split("\0").filter(Boolean);
}

export function runGate(root: string, args: string[] = []): GateResult {
  const entries = parseIndex(git(root, ["ls-files", "-s", "-z"]));
  if (entries.length === 0) throw new Error("git lists no tracked file");
  // A symlink is reported by checkIndex and never followed. A file deleted but not staged has nothing to read.
  const readable = new Set(
    entries.filter((e) => isRegular(e) && existsSync(join(root, e.path))).map((e) => e.path),
  );
  const tracked = new Set(entries.map((e) => e.path));
  let selected: string[] | undefined;
  let warningPaths: string[];
  if (args.length === 0) {
    warningPaths = [...tracked];
  } else if (args[0] === "--files" && args.length > 1) {
    selected = args.slice(1);
    const unknown = selected.filter((path) => !tracked.has(path));
    if (unknown.length > 0) throw new Error(`not a tracked file: ${unknown.join(", ")}`);
    warningPaths = selected;
  } else if (args[0] === "--base" && args.length === 2) {
    selected = diffPaths(root, args[1], false);
    warningPaths = diffPaths(root, args[1], true);
    const unknown = selected.filter((path) => !tracked.has(path));
    if (unknown.length > 0) throw new Error(`not a tracked file: ${unknown.join(", ")}`);
  } else {
    throw new Error(USAGE);
  }
  const changed = selected ? new Set(selected) : undefined;
  const checkedEntries = changed ? entries.filter((entry) => changed.has(entry.path)) : entries;
  const paths = selected ? selected.filter((path) => readable.has(path)) : [...readable];
  const problems = [
    ...checkIndex(checkedEntries),
    ...paths
      .filter((path) => WORKFLOW_FILE.test(path))
      .flatMap((path) => checkWorkflow(path, readFileSync(join(root, path), "utf8"))),
    ...paths.flatMap((path) => scanFile(path, readFileSync(join(root, path)))),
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
