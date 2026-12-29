// Times `bun lint` and `bun fmt --check` against oxlint and oxfmt, which they replaced, on this
// repository's own files and configuration files.
// Results are recorded in apps/documentation/src/content/docs/testing/lint-and-format-benchmark.md.
//
//   bun scripts/bench-toolchain.ts [runs]
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { cpus, loadavg, tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";

// The releases this repository had installed, and the newest ones when it moved.
const OXLINT = ["1.43.0", "1.100.0"];
const OXFMT = ["0.19.0", "0.85.0"];
const runs = Number(process.argv[2] ?? 30);
const root = resolve(import.meta.dir, "..");
const bun = process.execPath;

type Command = { cmd: string[]; path?: string; accepted?: number[] };

const run = ({ cmd, path, accepted = [0] }: Command, cwd = root) => {
  // A coding agent's variables change what the tools print, so they are left out.
  const env = {
    ...process.env,
    PATH: path ? `${path}${delimiter}${process.env.PATH}` : process.env.PATH,
  };
  delete env.CLAUDECODE;
  delete env.AI_AGENT;
  const result = Bun.spawnSync(cmd, { cwd, env, stdout: "pipe", stderr: "pipe" });
  if (!accepted.includes(result.exitCode)) {
    throw new Error(`${cmd.join(" ")} failed:\n${result.stdout}${result.stderr}`);
  }
  return `${result.stdout}${result.stderr}`;
};

// oxlint and oxfmt are installed outside the repository, which no longer has them, one directory
// per release. Both ship as Node scripts, which is how the package scripts ran them.
const temp = mkdtempSync(join(tmpdir(), "bench-toolchain-"));
const install = (name: string, version: string) => {
  const dir = join(temp, `${name}-${version}`);
  mkdirSync(dir);
  writeFileSync(join(dir, "package.json"), "{}");
  run({ cmd: [bun, "add", `${name}@${version}`] }, dir);
  return {
    bin: ["node", join(dir, "node_modules", name, "bin", name)],
    path: join(dir, "node_modules", ".bin"),
  };
};

const oxlint = OXLINT.map((v) => ({ v, ...install("oxlint", v) }));
const oxfmt = OXFMT.map((v) => ({ v, ...install("oxfmt", v) }));
// A format check exits 1 when a file differs, after checking every file: the old formatter does
// not agree with every file `bun fmt` wrote.
const check = [0, 1];

const cases: ({ task: string; tool: string } & Command)[] = [
  ...oxlint.map(({ v, bin }) => ({ task: "lint", tool: `oxlint ${v}`, cmd: bin })),
  { task: "lint", tool: `bun lint ${Bun.version}`, cmd: [bun, "lint", "--no-script"] },
  ...oxfmt.map(({ v, bin }) => ({
    task: "format check",
    tool: `oxfmt ${v}`,
    cmd: [...bin, "--check", "."],
    accepted: check,
  })),
  {
    task: "format check",
    tool: `bun fmt ${Bun.version}`,
    cmd: [bun, "fmt", "--no-script", "--check"],
  },
  // Both checks in one shell, the way the CI step chains them. `bun run <name>` finds the old
  // tools on PATH, as it found them in node_modules/.bin.
  {
    task: "CI check",
    tool: `before: oxlint ${OXLINT[0]} && oxfmt ${OXFMT[0]}`,
    cmd: ["sh", "-c", `"${bun}" run oxlint && "${bun}" run oxfmt --check .`],
    path: `${oxlint[0]!.path}${delimiter}${oxfmt[0]!.path}`,
    accepted: check,
  },
  {
    task: "CI check",
    tool: `after: bun run lint && bun run format:check`,
    cmd: ["sh", "-c", `"${bun}" run lint && "${bun}" run format:check`],
  },
];

const times = cases.map(() => [] as number[]);
const before = loadavg()[0]!;
// One unmeasured round warms the file cache. Tools alternate within each round, so a busy moment
// on the machine does not land on one of them only.
for (let round = 0; round <= runs; round++) {
  for (const [index, command] of cases.entries()) {
    const start = Bun.nanoseconds();
    run(command);
    if (round > 0) times[index]!.push((Bun.nanoseconds() - start) / 1e6);
  }
}

const ms = (value: number) => `${value.toFixed(0)} ms`;
console.log(`${cpus()[0]!.model}, ${cpus().length} cores, ${process.platform} ${process.arch}`);
console.log(`node ${run({ cmd: ["node", "--version"] }).trim()}, ${runs} runs per command`);
console.log(`load average ${before.toFixed(1)} before, ${loadavg()[0]!.toFixed(1)} after\n`);
rmSync(temp, { recursive: true, force: true });

console.log("\n| Task | Tool | Median | Min | Max |\n| --- | --- | --- | --- | --- |");
for (const [index, { task, tool }] of cases.entries()) {
  const sorted = times[index]!.toSorted((a, b) => a - b);
  const median = (sorted[(sorted.length - 1) >> 1]! + sorted[sorted.length >> 1]!) / 2;
  console.log(`| ${task} | ${tool} | ${ms(median)} | ${ms(sorted[0]!)} | ${ms(sorted.at(-1)!)} |`);
}
