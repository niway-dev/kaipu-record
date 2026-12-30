/** What the three commands share: their flags, their tools and how they report a failure. */
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { ConvexCli } from "./convex";
import { processTerminal, Prompter, type Terminal } from "./prompts";
import { Redactor } from "./redact";
import { type Runner, spawnRunner } from "./run";
import { describeProject, type LinkedProject, linkedProject, redirectProblem } from "./state";

export interface Deps {
  /** The repository root. */
  root: string;
  run: Runner;
  terminal: Terminal;
  print: (line: string) => void;
  /** The environment the commands inherit. */
  env: Record<string, string | undefined>;
  /** Pause between the checks that follow a deploy. */
  retryDelayMs: number;
}

export interface Flags {
  dev: boolean;
  yes: boolean;
  dryRun: boolean;
  force: boolean;
  jurisdiction?: string;
}

export function parseFlags(argv: string[], extra: Array<"force" | "jurisdiction"> = []): Flags {
  const { values } = parseArgs({
    args: argv,
    options: {
      dev: { type: "boolean", default: false },
      yes: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      ...(extra.includes("force") ? { force: { type: "boolean", default: false } } : {}),
      ...(extra.includes("jurisdiction") ? { jurisdiction: { type: "string" } } : {}),
    },
    strict: true,
  });
  const jurisdiction = values.jurisdiction as string | undefined;
  if (jurisdiction !== undefined && !/^[a-z]+$/.test(jurisdiction)) {
    throw new Error("--jurisdiction takes a name such as eu or fedramp.");
  }
  return {
    dev: values.dev === true,
    yes: values.yes === true,
    dryRun: values["dry-run"] === true,
    force: values.force === true,
    jurisdiction,
  };
}

export interface Context extends Deps {
  flags: Flags;
  redactor: Redactor;
  /** `print`, with every known secret removed. */
  log: (line: string) => void;
  prompter: Prompter;
  convex: ConvexCli;
}

export function createContext(deps: Deps, flags: Flags): Context {
  const redactor = new Redactor();
  const log = (line: string) => deps.print(redactor.text(line));
  return {
    ...deps,
    flags,
    redactor,
    log,
    prompter: new Prompter(deps.terminal, flags.yes, log),
    convex: new ConvexCli(deps.root, deps.run, redactor, flags.dev ? "development" : "production"),
  };
}

/** The linked cloud project, for the commands that only work on an existing server. */
export function requireProject(context: Context): LinkedProject {
  refuseRedirect(context);
  const linked = linkedProject(context.root);
  if (!linked)
    throw new Error("No Convex project is linked to this checkout. Run: bun run server:init");
  return linked;
}

export function refuseRedirect(context: Context): void {
  const problem = redirectProblem(context.root, context.env);
  if (problem) throw new Error(problem);
}

/** Prints what the command acts on, after refusing everything that would make that line wrong. */
export function announceTarget(context: Context, linked: LinkedProject): void {
  refuseRedirect(context);
  if (linked.local) {
    throw new Error(
      `${linked.deployment} is a backend on this machine, not a server others can reach. Delete CONVEX_DEPLOYMENT from apps/cloud/.env.local and run: bun run server:init`,
    );
  }
  // Without --prod, convex acts on the linked deployment itself, whatever its type.
  if (context.flags.dev && !linked.deployment.startsWith("dev:")) {
    throw new Error(
      `--dev acts on the linked deployment, and ${linked.deployment} is not a development deployment. Run without --dev, or link a development deployment.`,
    );
  }
  context.log(targetLine(context, linked));
}

function targetLine(context: Context, linked: LinkedProject): string {
  // The linked name is the development deployment's, so it is not the target in production.
  if (context.flags.dev) return `Target: the development deployment of ${describeProject(linked)}`;
  const project = linked.project
    ? `${linked.project} (team ${linked.team})`
    : `the project of ${linked.deployment}`;
  return `Target: the production deployment of ${project}`;
}

/** The entry point of a command: exit 0 on success, 1 on a failed check or an error. */
export async function main(
  command: (context: Context) => Promise<boolean>,
  extra: Array<"force" | "jurisdiction"> = [],
  argv = process.argv.slice(2),
): Promise<never> {
  const deps: Deps = {
    root: resolve(import.meta.dir, "../../.."),
    run: spawnRunner,
    env: process.env,
    terminal: processTerminal,
    print: (line) => console.log(line),
    retryDelayMs: 2000,
  };
  let context: Context | null = null;
  try {
    context = createContext(deps, parseFlags(argv, extra));
    process.exit((await command(context)) ? 0 : 1);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`✖ ${context ? context.redactor.text(message) : message}`);
    process.exit(1);
  }
}
