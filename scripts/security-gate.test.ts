import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  checkIndex,
  checkWorkflow,
  decidesWhatCiRuns,
  format,
  parseIndex,
  runGate,
  scanFile,
  scanText,
} from "./security-gate";

// Every planted character is written as an escape, so this file passes the gate it tests.
const root = join(import.meta.dir, "..");
const messages = (path: string, text: string) => scanText(path, text).map((p) => p.message);
const bytes = (text: string) => new TextEncoder().encode(text);

describe("hidden and control characters", () => {
  const planted: [string, string][] = [
    ["right-to-left override", "\u202e"],
    ["bidi isolate", "\u2066"],
    ["left-to-right mark", "\u200e"],
    ["Arabic letter mark", "\u061c"],
    ["tag letter", "\u{e0041}"],
    ["zero-width space", "\u200b"],
    ["zero-width joiner", "\u200d"],
    ["word joiner", "\u2060"],
    ["byte order mark", "\ufeff"],
    ["soft hyphen", "\u00ad"],
    ["Hangul filler", "\u3164"],
    ["line separator", "\u2028"],
    ["escape", "\u001b"],
    ["NUL", "\0"],
    ["delete", "\u007f"],
    ["C1 control", "\u009b"],
  ];
  for (const [name, char] of planted) {
    test(`${name} is rejected in code, in a test and in Markdown`, () => {
      for (const path of ["src/a.ts", "src/a.test.ts", "docs/a.md", "LICENSE"]) {
        expect(scanFile(path, bytes(`first\nab${char}c`))).toMatchObject([
          { path, line: 2, column: 3 },
        ]);
      }
    });
  }

  test("plain text, tabs, both line endings, typography and an escape sequence are allowed", () => {
    expect(
      scanText("src/a.ts", 'const a = "\\u202e";\r\n\t// a \u2014 b \u2192 c \u2026\n'),
    ).toEqual([]);
  });

  test("a byte order mark at the start of a file is seen", () => {
    expect(scanFile("src/a.ts", new Uint8Array([0xef, 0xbb, 0xbf, 0x61]))).toMatchObject([
      { line: 1, column: 1 },
    ]);
  });

  test("each problem has its own line and column", () => {
    expect(scanText("a.md", "\u200b\n\nx\u200by\u200b\n").map((p) => [p.line, p.column])).toEqual([
      [1, 1],
      [3, 2],
      [3, 4],
    ]);
  });
});

describe("variation selectors", () => {
  test("the emoji form of an emoji is allowed in code and in Markdown", () => {
    for (const path of ["src/a.ts", "CLAUDE.md", "README.md"]) {
      expect(messages(path, 'const a = "\u26a0\ufe0f \u2139\ufe0f";')).toEqual([]);
    }
  });

  test("one after a letter, a second in a row, and a supplementary one are rejected in code and in Markdown", () => {
    for (const path of ["src/a.ts", "CLAUDE.md", "docs/a.md"]) {
      for (const text of ["a\ufe0f", "\u26a0\ufe0f\ufe0f", "\u26a0\ufe01", "\u26a0\u{e0100}"]) {
        expect(messages(path, text)).toHaveLength(1);
      }
    }
  });
});

describe("zero-width joiner", () => {
  test("is allowed only inside an emoji in Markdown", () => {
    const joined = "family \u{1f468}\u200d\u{1f469}\u200d\u{1f467}";
    expect(messages("docs/a.md", joined)).toEqual([]);
    expect(messages("docs/a.mdx", joined)).toEqual([]);
    expect(messages("docs/a.md", "a\u200db")).toHaveLength(1);
    expect(messages("src/a.ts", joined)).toHaveLength(2);
    expect(messages("README.md", "text \u200d text")).toHaveLength(1);
  });
});

describe("letters that can pass for ASCII", () => {
  const lookalikes = [
    "\u0430", // Cyrillic a
    "\u03bf", // Greek omicron
    "\u0395", // Greek capital epsilon
    "\uff41", // fullwidth a
    "\u{1d41a}", // mathematical bold small a
    "\u0301", // combining acute accent
  ];

  test("Cyrillic, Greek, fullwidth, mathematical and combining letters are rejected in every code file", () => {
    for (const path of [
      "src/a.ts",
      "src/a.test.ts",
      "src/fixtures/a.json",
      "src/fixtures/a.jsonc",
      "src/a.swift",
      "scripts/a.ps1",
      "patches/a.patch",
      "scripts/a.nsh",
      "src/a.html",
      "src/a.css",
      "src/a.svg",
      ".npmrc",
      "src/a.astro",
      ".github/workflows/a.yml",
      "scripts/a.sh",
      "package.json",
      "bin/kaipu",
      ".gitattributes",
      ".gitmodules",
      ".gitignore",
      ".dockerignore",
      ".github/CODEOWNERS",
      "Dockerfile.ci",
      "app.Dockerfile",
      "makefile",
      "GNUmakefile",
    ]) {
      for (const char of lookalikes) {
        expect(messages(path, `p${char}y`)).toHaveLength(1);
      }
    }
  });

  test("letters outside the allowlist and blank lookalikes are rejected in code", () => {
    for (const char of ["\u0430", "\u05d0", "\u0627", "\u0915"]) {
      expect(messages("src/a.ts", `p${char}y`)).toHaveLength(1);
    }
    for (const char of ["\u2800", "\u00a0", "\u202f", "\u3000", "\u2007"]) {
      expect(messages("src/a.ts", `a${char}b`)).toHaveLength(1);
    }
    expect(
      messages("src/a.ts", "caf\u00e9 \u0394\u03c3\u03a3\u03b5\u03c9\u03b1 \u65e5 \ud55c \u304b"),
    ).toEqual([]);
  });

  test("extensionless shebang scripts are checked as code", () => {
    for (const char of lookalikes) {
      expect(messages("tools/run", `#!/usr/bin/env bash\necho p${char}y\n`)).toHaveLength(1);
    }
  });

  test("Latin accents and the Greek symbols of the translations and editor math are allowed in code", () => {
    const text = "caf\u00e9 ni\u00f1o \u0394 \u03c3 \u03b5 \u03b4";
    for (const path of [
      "src/a.ts",
      "packages/i18n/messages/es.json",
      "apps/kaipu-record/src/renderer/src/features/video-editor/export/export-plan.ts",
    ]) {
      expect(messages(path, text)).toEqual([]);
    }
    expect(
      scanFile(
        "packages/i18n/messages/es.json",
        readFileSync(join(root, "packages/i18n/messages/es.json")),
      ),
    ).toEqual([]);
    expect(
      scanFile(
        "apps/kaipu-record/src/renderer/src/features/video-editor/export/export-plan.ts",
        readFileSync(
          join(
            root,
            "apps/kaipu-record/src/renderer/src/features/video-editor/export/export-plan.ts",
          ),
        ),
      ),
    ).toEqual([]);
  });

  test("non-lookalike scripts and Latin letters with diacritics stay allowed in code", () => {
    const localised = "\u65e5\u672c\u8a9e \uc624\uc804 Demo.ED\u0130T \u0131";
    for (const path of ["src/a.ts", "src/a.test.ts", "src/fixtures/a.json"]) {
      expect(messages(path, localised)).toEqual([]);
    }
  });

  test("prose keeps its letters", () => {
    expect(messages("README.md", "Ni\u00f1o \u0430")).toEqual([]);
  });
});

describe("files", () => {
  test("binary types are skipped, and a NUL byte does not hide a non-binary file", () => {
    const binary = new Uint8Array([0, 0xff, 0xfe]);
    for (const path of [
      "docs/a.png",
      "docs/a.jpg",
      "docs/a.icns",
      "docs/a.mp4",
      "docs/a.webm",
      "docs/a.icc",
      "docs/a.woff2",
      "docs/a.ttf",
    ]) {
      expect(scanFile(path, binary)).toEqual([]);
    }
    for (const path of [
      "docs/a.pdf",
      "docs/a.zip",
      "docs/a.wasm",
      "docs/a.node",
      "docs/a.exe",
      "src/a.ts",
      "src/a.txt",
    ]) {
      expect(scanFile(path, binary)).toMatchObject([
        { message: expect.stringContaining("not valid UTF-8") },
      ]);
    }
    expect(scanFile("src/a.ts", bytes("a\0\u202e"))).toHaveLength(2);
    expect(scanFile("src/a.txt", bytes("a\0\u202e"))).toHaveLength(2);
    expect(scanFile("docs/a.png", bytes("\u202e"))).toHaveLength(1);
  });

  test("a report is printable ASCII, whatever the file is called", () => {
    expect(format({ path: "a\n::error::\u202e", line: 3, column: 4, message: "bad" })).toBe(
      "a\\u{a}::error::\\u{202e}:3:4: bad",
    );
  });
});

describe("git index", () => {
  const record = (mode: string, path: string) => `${mode} ${"0".repeat(40)} 0\t${path}\0`;

  test("regular and executable files pass", () => {
    expect(
      checkIndex(parseIndex(record("100644", "src/a b.ts") + record("100755", "bin/run"))),
    ).toEqual([]);
  });

  test("a symlink and a submodule are rejected", () => {
    expect(checkIndex(parseIndex(record("120000", "docs/link") + record("160000", "lib")))).toEqual(
      [
        { path: "docs/link", message: "symlink (mode 120000)" },
        { path: "lib", message: "submodule (mode 160000)" },
      ],
    );
  });

  test("a file name is held to the same characters", () => {
    expect(
      checkIndex(
        parseIndex(record("100644", "src/\u0435ngine.ts") + record("100644", "docs/\u202ea.md")),
      ),
    ).toHaveLength(2);
  });
});

describe("workflow triggers", () => {
  const path = ".github/workflows/a.yml";

  test("ordinary triggers and comments pass, but the forbidden words are rejected even in comments", () => {
    expect(
      checkWorkflow(path, "# ordinary comment\non:\n  pull_request: # inline\n  push:\n"),
    ).toEqual([]);
    for (const comment of ["# no pull_request_target", "# no workflow_run"]) {
      expect(checkWorkflow(path, `${comment}\non: [pull_request]\n`)).toHaveLength(1);
    }
  });

  test("a forbidden trigger is rejected in every form YAML gives it", () => {
    for (const trigger of ["pull_request_target", "workflow_run"]) {
      for (const on of [
        `on: ${trigger}`,
        `on: [push, ${trigger}]`,
        `on:\n  ${trigger}:\n    branches: [main]`,
        `"on":\n  "${trigger}": {}`,
        `? "${trigger}"\n: {}`,
        `--- { on: ${trigger}, jobs: {} }`,
      ]) {
        expect(checkWorkflow(path, on)).toMatchObject([
          { message: expect.stringContaining(trigger) },
        ]);
      }
    }
  });

  test("an escape or a line continuation inside a quoted key does not hide it", () => {
    expect(checkWorkflow(path, 'on:\n  "pull_request\\x5ftarget": {}\n')).toHaveLength(1);
    expect(checkWorkflow(path, 'on: ["workflow\\u005frun"]\n')).toHaveLength(1);
    for (const trigger of ["pull_request_target", "workflow_run"]) {
      const [first, second] = [trigger.slice(0, -6), trigger.slice(-6)];
      expect(checkWorkflow(path, `on: "${first}\\\n  ${second}"\n`)).toHaveLength(1);
      expect(checkWorkflow(path, `on: ["${first}\\\n  ${second}"]\n`)).toHaveLength(1);
      expect(checkWorkflow(path, `{ name: "a\n# ", on: ${trigger}, jobs: {} }\n`)).toHaveLength(1);
      expect(checkWorkflow(path, `{ name: 'a\n# ', on: ${trigger}, jobs: {} }\n`)).toHaveLength(1);
    }
  });

  test("bare CR, YAML tags, multiple documents and an out-of-range escape", () => {
    expect(checkWorkflow(path, "on: [pull_request]\rjobs: {}\r")).toMatchObject([
      { message: expect.stringContaining("carriage return") },
    ]);
    expect(checkWorkflow(path, "on: [pull_request]\nx: !!str 1\n")).toMatchObject([
      { message: expect.stringContaining("YAML tag") },
    ]);
    expect(() => checkWorkflow(path, 'on: "\\UFFFFFFFF"\n')).not.toThrow();
  });

  test("a multi-document workflow is rejected even when a forbidden trigger is escaped", () => {
    const escaped = checkWorkflow(
      path,
      'on:\n  "pull_request\\x5ftarget": {}\njobs: {}\n---\nx: 1\n',
    );
    expect(escaped.some((p) => p.message.includes("pull_request_target"))).toBe(true);
    expect(escaped.some((p) => p.message.includes("multi-document"))).toBe(true);
    const benign = checkWorkflow(path, "on: [pull_request]\njobs: {}\n---\nx: 1\n");
    expect(benign).toMatchObject([{ message: expect.stringContaining("multi-document") }]);
  });
});

describe("CI-deciding paths", () => {
  test("warns about workflows, scripts, manifests, lockfiles and configs, not ordinary code", () => {
    for (const path of [
      ".github/workflows/pr-checks.yml",
      "scripts/security-gate.ts",
      "package.json",
      "apps/web-hono/package.json",
      "bun.lock",
      "bunfig.toml",
      "turbo.json",
      "patches/uiohook-napi.patch",
      ".oxlintrc.json",
      ".oxfmtrc.json",
      "apps/web-hono/vitest.config.ts",
      "apps/web-hono/vitest.browser.config.ts",
      "apps/kaipu-record/playwright.config.ts",
      "apps/web-hono/scripts/deploy.ts",
      "wrangler.jsonc",
      "vite.config.ts",
      "apps/kaipu-record/electron.vite.config.ts",
      "astro.config.mjs",
      "tsconfig.json",
      "apps/kaipu-record/tsconfig.web.json",
      ".npmrc",
      ".gitattributes",
      ".gitmodules",
    ]) {
      expect(decidesWhatCiRuns(path)).toBe(true);
    }
    expect(decidesWhatCiRuns("apps/kaipu-record/src/a.ts")).toBe(false);
    expect(decidesWhatCiRuns("README.md")).toBe(false);
  });
});

describe("the gate on a repository", () => {
  const made: string[] = [];
  afterEach(() => {
    for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  const git = (dir: string, ...args: string[]) => {
    const out = spawnSync(
      "git",
      [
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@example.com",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd: dir, encoding: "utf8" },
    );
    if (out.status !== 0) throw new Error(out.stderr);
    return out.stdout.trim();
  };
  const write = (dir: string, path: string, text: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  /** A repository that holds the gate itself, so the command can run against it. */
  function repo(): string {
    const dir = mkdtempSync(join(tmpdir(), "security-gate-"));
    made.push(dir);
    mkdirSync(join(dir, "scripts"));
    copyFileSync(join(import.meta.dir, "security-gate.ts"), join(dir, "scripts/security-gate.ts"));
    write(dir, ".github/workflows/ci.yml", "on: [pull_request]\n");
    git(dir, "init", "-q");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "base");
    return dir;
  }
  const run = (dir: string, ...args: string[]) =>
    spawnSync(process.execPath, [join(dir, "scripts/security-gate.ts"), ...args], {
      cwd: dir,
      encoding: "utf8",
    });

  test("the gate and its tests pass their own file scan", () => {
    for (const path of ["scripts/security-gate.ts", "scripts/security-gate.test.ts"]) {
      expect(scanFile(path, readFileSync(join(root, path)))).toEqual([]);
    }
  });

  test("the command exits 0 when clean, 1 with a problem and 2 when it cannot run", () => {
    const dir = repo();
    expect(run(dir).status).toBe(0);
    write(dir, "src/a.ts", "// \u202e\n");
    git(dir, "add", "-A");
    const failed = run(dir);
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain("src/a.ts:1:4: U+202E");
    expect(run(dir, "--files", "missing.ts").status).toBe(2);
    expect(run(dir, "--base", "no-such-commit").status).toBe(2);
    expect(run(dir, "--unknown").status).toBe(2);
  });

  test("a real symlink in the changed entries is rejected and not followed", () => {
    const dir = repo();
    write(dir, "outside.txt", "\u202e");
    symlinkSync("outside.txt", join(dir, "link.ts"));
    git(dir, "add", "link.ts");
    expect(runGate(dir).problems).toEqual([{ path: "link.ts", message: "symlink (mode 120000)" }]);
  });

  test("--base checks only changed entries, while whole-tree and --files modes cover what they select", () => {
    const dir = repo();
    write(dir, "src/old.ts", "// \u200b\n");
    write(dir, ".github/workflows/old.yaml", "on: workflow_run\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "old");
    const base = git(dir, "rev-parse", "HEAD");
    write(dir, "src/new.ts", "// \u200b\n");
    git(dir, "add", "-A");
    const paths = (args: string[]) => runGate(dir, args).problems.map((p) => p.path);
    expect(paths(["--base", base])).toEqual(["src/new.ts"]);
    expect(paths(["--files", "src/old.ts"])).toEqual(["src/old.ts"]);
    expect(paths([])).toEqual([".github/workflows/old.yaml", "src/new.ts", "src/old.ts"]);
  });

  test("a new symlink is rejected under --base and an unchanged one is not reported", () => {
    const dir = repo();
    symlinkSync("scripts/security-gate.ts", join(dir, "old-link.ts"));
    git(dir, "add", "old-link.ts");
    git(dir, "commit", "-qm", "old symlink");
    const base = git(dir, "rev-parse", "HEAD");
    symlinkSync("scripts/security-gate.ts", join(dir, "new-link.ts"));
    git(dir, "add", "new-link.ts");
    expect(runGate(dir, ["--base", base]).problems).toEqual([
      { path: "new-link.ts", message: "symlink (mode 120000)" },
    ]);
  });

  // APFS refuses a file name that is not UTF-8.
  test.skipIf(process.platform === "darwin")(
    "a non-UTF-8 or control-character path fails and is never dropped",
    () => {
      const dir = repo();
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(
        Buffer.concat([Buffer.from(`${dir}/src/evil`), Buffer.from([0xff]), Buffer.from(".ts")]),
        "export const x = 1;\n",
      );
      write(dir, "src/new\nline.ts", "x\n");
      write(dir, "src/new\ttab.ts", "x\n");
      write(dir, "src/new\ufffd.ts", "x\n");
      git(dir, "add", "-A");
      const problems = runGate(dir).problems;
      expect(problems.some((p) => p.message === "file path is not valid UTF-8")).toBe(true);
      expect(problems).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            path: "src/new\nline.ts",
            message: "file path contains a newline",
          }),
          expect.objectContaining({ path: "src/new\ttab.ts", message: "file path contains a tab" }),
          expect.objectContaining({
            path: "src/new\ufffd.ts",
            message: "file path contains U+FFFD",
          }),
        ]),
      );
    },
  );

  // APFS refuses a file name that is not UTF-8.
  test.skipIf(process.platform === "darwin")(
    "a non-UTF-8 path in --base is reported and not dropped from the changed entries",
    () => {
      const dir = repo();
      const base = git(dir, "rev-parse", "HEAD");
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(
        Buffer.concat([Buffer.from(`${dir}/src/evil`), Buffer.from([0xff]), Buffer.from(".ts")]),
        "export const x = 1;\n",
      );
      git(dir, "add", "-A");
      const result = runGate(dir, ["--base", base]);
      expect(result.problems.some((p) => p.message === "file path is not valid UTF-8")).toBe(true);
    },
  );

  test("--base reports problems on added lines only, from the diff hunks", () => {
    const dir = repo();
    write(dir, "src/a.ts", "// \uff21 fullwidth\nconst a = 1;\n");
    write(
      dir,
      "apps/kaipu-record/build/installer-privacy-notice.txt",
      "\ufeffline one\nline two\n",
    );
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "base");
    const base = git(dir, "rev-parse", "HEAD");
    // Editing another line keeps the pre-existing offending lines untouched and silent.
    write(dir, "src/a.ts", "// \uff21 fullwidth\nconst a = 2;\n");
    write(
      dir,
      "apps/kaipu-record/build/installer-privacy-notice.txt",
      "\ufeffline one\nline two changed\n",
    );
    git(dir, "add", "-A");
    expect(runGate(dir, ["--base", base]).problems).toEqual([]);
    // Duplicating an offending line counts as added, even though the text already existed.
    write(dir, "src/a.ts", "// \uff21 fullwidth\n// \uff21 fullwidth\nconst a = 2;\n");
    git(dir, "add", "src/a.ts");
    expect(runGate(dir, ["--base", base]).problems).toEqual([
      expect.objectContaining({
        path: "src/a.ts",
        line: 2,
        message: expect.stringContaining("U+FF21"),
      }),
    ]);
    // A new problem on an added line is reported with its new line number.
    write(dir, "src/a.ts", "// \uff21 fullwidth\nconst a = 2;\nconst b = '\u202e';\n");
    git(dir, "add", "src/a.ts");
    expect(runGate(dir, ["--base", base]).problems).toEqual([
      expect.objectContaining({
        path: "src/a.ts",
        line: 3,
        message: expect.stringContaining("U+202E"),
      }),
    ]);
    // Moving the offending line to another file (with --no-renames it is a new file)
    // counts as added even though the text already existed in the base.
    write(dir, "src/a.ts", "const a = 2;\n");
    write(dir, "src/b.ts", "// \uff21 fullwidth\n");
    git(dir, "add", "-A");
    const moved = runGate(dir, ["--base", base]).problems;
    expect(moved).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: "src/b.ts",
          line: 1,
          message: expect.stringContaining("U+FF21"),
        }),
      ]),
    );
    expect(moved.some((problem) => problem.path === "src/a.ts")).toBe(false);
    expect(runGate(dir, ["--files", "src/b.ts"]).problems.length).toBeGreaterThan(0);
  });

  test("--base cannot be silenced by the pull request's .gitattributes or a NUL byte", () => {
    const dir = repo();
    const base = git(dir, "rev-parse", "HEAD");
    write(dir, ".gitattributes", "* -diff\n*.sh binary\n");
    write(dir, "src/a.ts", "const a = '\u202e';\n");
    write(dir, "src/b.sh", "echo '\u202e'\n");
    write(dir, "src/c.ts", "// \0\nconst c = '\u202e';\n");
    git(dir, "add", "-A");
    const flagged = runGate(dir, ["--base", base]).problems;
    for (const path of ["src/a.ts", "src/b.sh", "src/c.ts"]) {
      expect(flagged).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ path, message: expect.stringContaining("U+202E") }),
        ]),
      );
    }
  });

  test("a file name that starts with a byte order mark is not read as its clean twin", () => {
    const dir = repo();
    write(dir, "evil.ts", "const a = 1;\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "clean twin");
    const base = git(dir, "rev-parse", "HEAD");
    write(dir, "\ufeffevil.ts", "const a = '\u202e';\n");
    git(dir, "add", "-A");
    const messages = runGate(dir, ["--base", base]).problems.map((problem) => problem.message);
    expect(messages.some((message) => message.includes("U+FEFF"))).toBe(true);
    expect(messages.some((message) => message.includes("U+202E"))).toBe(true);
  });

  test("--base judges the committed bytes, not the checked-out copy", () => {
    const dir = repo();
    const base = git(dir, "rev-parse", "HEAD");
    write(dir, "src/a.ts", "const a = '\u202e';\n");
    git(dir, "add", "-A");
    write(dir, "src/a.ts", "const a = 1;\n");
    expect(runGate(dir, ["--base", base]).problems).toEqual([
      expect.objectContaining({ path: "src/a.ts", line: 1 }),
    ]);
  });

  test("--base checks every line of a new file", () => {
    const dir = repo();
    const base = git(dir, "rev-parse", "HEAD");
    write(dir, "src/new.ts", "const a = 1;\nconst b = '\u202e';\n");
    git(dir, "add", "-A");
    expect(runGate(dir, ["--base", base]).problems).toEqual([
      expect.objectContaining({ path: "src/new.ts", line: 2 }),
    ]);
  });

  test("warnings list changed CI-deciding files without failing the gate", () => {
    const dir = repo();
    const base = git(dir, "rev-parse", "HEAD");
    write(dir, ".github/workflows/ci.yml", "on: [pull_request, push]\n");
    write(dir, "scripts/tool.ts", "export const x = 1;\n");
    write(dir, "package.json", "{}\n");
    write(dir, "README.md", "hello\n");
    git(dir, "add", "-A");
    const result = runGate(dir, ["--base", base]);
    expect(result.problems).toEqual([]);
    expect(result.warnings).toEqual([
      ".github/workflows/ci.yml",
      "package.json",
      "scripts/tool.ts",
    ]);
    const out = run(dir, "--base", base);
    expect(out.status).toBe(0);
    expect(out.stderr).toContain("security gate: warning: changed files that decide what CI runs");
    expect(out.stderr).toContain(".github/workflows/ci.yml");
    expect(out.stderr).toContain("package.json");
    expect(out.stderr).toContain("scripts/tool.ts");
    expect(out.stderr).not.toContain("README.md");
  });

  test("the workflow's security gate step runs the BASE copy against the PR tree and fails when the base has none", () => {
    const workflow = readFileSync(join(root, ".github/workflows/pr-checks.yml"), "utf8");
    const lines = workflow.split("\n");
    const start = lines.findIndex((line) => line === "  security_gate:");
    expect(start).toBeGreaterThan(-1);
    let end = lines.length;
    for (let i = start + 1; i < lines.length; i++) {
      if (/^ {2}[A-Za-z_][\w-]*:/.test(lines[i]!)) {
        end = i;
        break;
      }
    }
    const block = lines.slice(start, end).join("\n");
    const marker = "- name: Check the pull request tree with the base commit's gate";
    const at = block.indexOf(marker);
    expect(at).toBeGreaterThan(-1);
    const runMatch = block
      .slice(at)
      .match(/\n {8}run: \|\n([\s\S]*?)(?=\n {6}- name:|\n {2}[a-z_-]+:|$)/);
    expect(runMatch).not.toBeNull();
    const step = runMatch![1]!
      .split("\n")
      .map((line) => (line.startsWith("          ") ? line.slice(10) : line))
      .join("\n");

    const workspace = mkdtempSync(join(tmpdir(), "security-gate-workspace-"));
    const runnerTemp = mkdtempSync(join(tmpdir(), "security-gate-runner-temp-"));
    made.push(workspace, runnerTemp);
    const dir = repo();
    const base = git(dir, "rev-parse", "HEAD");
    write(dir, "src/a.ts", "// \u202e\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "pr");
    const pr = join(workspace, "pr");
    const baseDir = join(workspace, "base");
    spawnSync("git", ["clone", "-q", dir, pr], { encoding: "utf8" });
    mkdirSync(join(baseDir, "scripts"), { recursive: true });
    copyFileSync(join(dir, "scripts/security-gate.ts"), join(baseDir, "scripts/security-gate.ts"));
    const env = {
      ...process.env,
      PATH: `${dirname(process.execPath)}:${process.env.PATH}`,
      GITHUB_WORKSPACE: workspace,
      RUNNER_TEMP: runnerTemp,
      BASE_SHA: base,
    };
    const runStep = () =>
      spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", step], {
        cwd: workspace,
        encoding: "utf8",
        env,
      });
    const failed = runStep();
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain("src/a.ts:1:4: U+202E");
    rmSync(join(baseDir, "scripts/security-gate.ts"));
    const missing = runStep();
    expect(missing.status).toBe(1);
    expect(`${missing.stdout}${missing.stderr}`).toContain("Security gate missing");
  });
});

describe("CI wiring", () => {
  const workflow = readFileSync(join(root, ".github/workflows/pr-checks.yml"), "utf8");
  const jobBlock = (id: string): string => {
    const lines = workflow.split("\n");
    const start = lines.findIndex((line) => line === `  ${id}:`);
    if (start === -1) throw new Error(`job '${id}' not found`);
    let end = lines.length;
    for (let i = start + 1; i < lines.length; i++) {
      if (/^ {2}[A-Za-z_][\w-]*:/.test(lines[i]!)) {
        end = i;
        break;
      }
    }
    return lines.slice(start, end).join("\n");
  };

  test("security_gate checks out the PR tree and base separately, without credentials or secrets", () => {
    const gate = jobBlock("security_gate");
    expect(gate).toContain("needs.changes.outputs.external == 'true'");
    expect(gate).toContain("permissions:\n      contents: read");
    expect(gate).not.toMatch(/\n {4}environment:/);
    expect(gate).not.toMatch(/\$\{\{ secrets\./);
    const checkouts = [...gate.matchAll(/uses: actions\/checkout@[0-9a-f]+/g)];
    expect(checkouts).toHaveLength(2);
    expect([...gate.matchAll(/persist-credentials: false/g)]).toHaveLength(2);
    expect(gate).toContain("path: pr");
    expect(gate).toContain("path: base");
    expect(gate).toContain("ref: ${{ github.event.pull_request.base.sha }}");
    expect(gate).toContain('gate="$GITHUB_WORKSPACE/base/scripts/security-gate.ts"');
    expect(gate).toContain('if [ ! -f "$gate" ]');
    expect(gate).toContain('cd "$RUNNER_TEMP"');
    expect(gate).toContain('bun "$gate" --root "$GITHUB_WORKSPACE/pr" --base "$BASE_SHA"');
    expect(gate).not.toContain('gate="$GITHUB_WORKSPACE/scripts/security-gate.ts"');
  });

  test("external runs restore caches without saving them, and the owner path keeps the saving cache", () => {
    const restoreSteps = workflow.match(/uses: actions\/cache\/restore@[0-9a-f]+/g) ?? [];
    const saveOrRestoreSteps = workflow.match(/uses: actions\/cache@[0-9a-f]+/g) ?? [];
    expect(restoreSteps).toHaveLength(10);
    expect(saveOrRestoreSteps).toHaveLength(10);
    expect(workflow).toMatch(
      /name: Restore Bun dependency cache \(external, no save\)\n {8}if: \$\{\{ needs\.changes\.outputs\.external == 'true' \}\}\n {8}uses: actions\/cache\/restore@[0-9a-f]+/,
    );
    expect(workflow).toMatch(
      /name: Restore Turbo task cache \(external, no save\)\n {8}if: \$\{\{ needs\.changes\.outputs\.external == 'true' \}\}\n {8}uses: actions\/cache\/restore@[0-9a-f]+/,
    );
  });

  test("verifying parts run for forks only after the gate, and the gate reports a failed gate", () => {
    for (const id of ["lint", "types", "tests", "tests_desktop", "bundles", "docs"]) {
      const block = jobBlock(id);
      expect(block).toContain("needs: [changes, security_gate]");
      expect(block).toContain(
        "needs.changes.outputs.external == 'true' && needs.security_gate.result == 'success'",
      );
      expect(block).toContain(
        "github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name != github.repository && format('-{0}', github.run_id)",
      );
    }
    const verify = jobBlock("verify");
    expect(verify).toContain("SECURITY_GATE: ${{ needs.security_gate.result }}");
    expect(verify).toContain('if [ "$EXTERNAL" = "true" ] && [ "$SECURITY_GATE" != "success" ]');
    expect(verify).toContain("EXTERNAL: ${{ github.event_name == 'pull_request'");
    expect(verify).not.toContain("!cancelled()");
    const gate = jobBlock("gate");
    expect(gate).toContain("needs.changes.outputs.external == 'false'");
    expect(gate).toContain('if [ "$RELEASE" = "false" ] && [ "$EXTERNAL" = "false" ]');
    expect(gate).not.toContain("!cancelled()");
    const legacy = jobBlock("legacy-gate");
    expect(legacy).not.toContain("!cancelled()");
    expect(jobBlock("cancel-superseded")).not.toContain("github.run_id");
  });

  test("fork-capable checkouts do not persist credentials, and PR-code steps have a timeout", () => {
    for (const id of ["lint", "types", "tests", "tests_desktop", "bundles", "docs"]) {
      const block = jobBlock(id);
      expect(block).toContain(
        "persist-credentials: ${{ needs.changes.outputs.external == 'false' }}",
      );
      for (const match of block.matchAll(/^ {6}- name: (.+)$/gm)) {
        const after = block.slice(match.index!);
        const next = after.slice(1).search(/^ {6}- name: /m);
        const step = next === -1 ? after : after.slice(0, next + 1);
        if (/^ {8}run: \|/m.test(step) || /^ {8}run: [^|]/m.test(step)) {
          expect(step).toMatch(/^ {8}timeout-minutes: \d+$/m);
        }
      }
    }
  });
});
