#!/usr/bin/env bun
/**
 * Carries Kaipu Cloud's variables out of Infisical, their only source. For the Kaipu team.
 *
 *   bun env:push dev    Infisical dev  → the linked Convex development deployment
 *   bun env:push prod   Infisical prod → the GitHub `production` environment; the next cloud
 *                       release takes them from there to Convex
 *
 * Flags: --dry-run (names only, no change), --yes (no question).
 */
import { announceTarget, type Context, main, requireProject } from "./lib/context";
import { readInfisical } from "./lib/infisical";
import {
  applyChanges,
  CLOUD_VARIABLES,
  cloudValues,
  deploymentChanges,
  describeRetired,
  describeValues,
  githubName,
  RETIRED_PLAIN,
  RETIRED_VARIABLES,
  type Values,
  valuesProblem,
} from "./lib/variables";

export const TAG = "cloud";
const DESKTOP_TAG = "kaipu-record";
const REPOSITORY = "niway-dev/kaipu-record";
const DEPLOY_KEY = "CONVEX_DEPLOY_KEY";
/** Where a desktop release finds the server. */
export const DESKTOP_VARIABLES = ["MAIN_VITE_SERVER_URL", "MAIN_VITE_WEB_URL"];

function check(environment: string, values: Values): void {
  const problem = valuesProblem(values);
  if (problem) {
    throw new Error(
      `Infisical ${environment} (tag ${TAG}): ${problem}. A variable without the tag counts as missing. Nothing was changed.`,
    );
  }
}

async function accepted(context: Context): Promise<boolean> {
  if (context.flags.dryRun) {
    context.log("Nothing was changed.");
    return false;
  }
  if (await context.prompter.confirm("Apply?", true)) return true;
  context.log("Nothing was changed.");
  return false;
}

export async function pushDev(context: Context): Promise<boolean> {
  const linked = requireProject(context);
  announceTarget(context, linked);
  const values = cloudValues(context, await readInfisical(context, "dev", TAG));
  check("dev", values);
  const changes = deploymentChanges(values, await context.convex.variableNames());
  describeValues(context, values, changes.remove);
  if (!(await accepted(context))) return true;
  await applyChanges(context, changes);
  describeRetired(context, changes.remove, "");
  context.log("Done. Check it with: bun run server:status --dev");
  return true;
}

type Store = "secret" | "variable";

async function gh(context: Context, what: string, args: string[], input?: string): Promise<string> {
  const target = ["--env", "production", "--repo", REPOSITORY];
  const result = await context.run(["gh", ...args, ...target], { cwd: context.root, input });
  if (result.code !== 0) {
    throw new Error(`${what} failed (exit ${result.code}).\n${result.stderr.trim()}`);
  }
  return result.stdout;
}

async function stored(context: Context, store: Store): Promise<Set<string>> {
  const out = await gh(context, `Listing GitHub ${store}s`, [store, "list", "--json", "name"]);
  return new Set((JSON.parse(out) as Array<{ name: string }>).map(({ name }) => name));
}

export async function pushProd(context: Context): Promise<boolean> {
  context.log(
    `Target: the production environment of github.com/${REPOSITORY}, as ${githubName("<name>")}`,
  );
  const [tagged, desktop, secrets, variables] = await Promise.all([
    readInfisical(context, "prod", TAG),
    readInfisical(context, "prod", DESKTOP_TAG),
    stored(context, "secret"),
    stored(context, "variable"),
  ]);
  const values = cloudValues(context, tagged);
  check("prod", values);
  const key = tagged[DEPLOY_KEY]?.trim();
  if (key) context.redactor.add(key);
  if (!key?.startsWith("prod:")) {
    throw new Error(
      `Infisical prod (tag ${TAG}): ${DEPLOY_KEY} must be the deploy key of the production deployment. Nothing was changed.`,
    );
  }
  const addresses = Object.fromEntries(
    DESKTOP_VARIABLES.map((name) => [name, desktop[name]?.trim() ?? ""]),
  );
  const badAddress = DESKTOP_VARIABLES.find((name) => !addresses[name]!.startsWith("https://"));
  if (badAddress) {
    throw new Error(
      `Infisical prod (tag ${DESKTOP_TAG}): ${badAddress} must be an https address. Nothing was changed.`,
    );
  }

  const storeOf = (name: string): Store =>
    CLOUD_VARIABLES[name]?.plain || RETIRED_PLAIN.has(name) ? "variable" : "secret";
  const remove = [...Object.keys(CLOUD_VARIABLES), ...RETIRED_VARIABLES].filter(
    (name) =>
      !values[name] && (storeOf(name) === "secret" ? secrets : variables).has(githubName(name)),
  );
  describeValues(context, values, remove);
  context.log(`Also set: ${[DEPLOY_KEY, ...DESKTOP_VARIABLES].join(", ")}`);
  if (!(await accepted(context))) return true;

  const all: Array<[Store, string, string]> = [
    ...Object.entries(values).map(([name, value]): [Store, string, string] => [
      storeOf(name),
      githubName(name),
      value,
    ]),
    ["secret", DEPLOY_KEY, key],
    ...Object.entries(addresses).map(([name, value]): [Store, string, string] => [
      "variable",
      name,
      value,
    ]),
  ];
  // Without --body, `gh` reads the value from standard input.
  for (const [store, name, value] of all) {
    await gh(context, `Setting ${name}`, [store, "set", name], value);
  }
  for (const name of remove) {
    await gh(context, `Removing ${name}`, [storeOf(name), "delete", githubName(name)]);
  }
  describeRetired(context, remove, " --prod");
  context.log("Done. The next cloud and desktop releases use these values.");
  return true;
}

if (import.meta.main) {
  const [environment, ...flags] = process.argv.slice(2);
  if (environment === "dev") await main(pushDev, [], [...flags, "--dev"]);
  else if (environment === "prod") await main(pushProd, [], flags);
  else {
    console.error("usage: bun env:push <dev|prod> [--dry-run] [--yes]");
    process.exit(2);
  }
}
