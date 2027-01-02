#!/usr/bin/env bun
/**
 * `bun run server:upgrade`: deploys this checkout to the linked server, then checks it.
 *
 * Flags: --dev (development deployment), --dry-run, --force (deploy local changes, or over a commit
 * this checkout does not contain).
 */
import { announceTarget, type Context, main, requireProject } from "./lib/context";
import {
  checkoutCommit,
  COMMIT_VARIABLE,
  isAncestor,
  shortCommit,
  toolProblems,
  variable,
} from "./lib/state";
import { applyChanges, describeRetired, RETIRED_VARIABLES } from "./lib/variables";
import { checkServer } from "./status";

/**
 * Builds the web app, so that a build that fails leaves the server as it was, then deploys the
 * backend and the web app, moves what the new code stores elsewhere, then notes on the deployment
 * which commit it runs. `configure` runs after the build and before the new code, which may need a
 * variable the old code did not.
 */
export async function deploy(
  context: Context,
  names: Set<string>,
  configure?: () => Promise<void>,
): Promise<void> {
  context.log("Building the web app…");
  await context.convex.buildWeb();
  await configure?.();
  context.log("Deploying the backend…");
  await context.convex.deployBackend();
  context.log("Uploading the web app…");
  await context.convex.uploadWeb();
  await context.convex.moveInvitations();
  const commit = await checkoutCommit(context.root, context.run);
  const recorded = await variable(context.convex, names, COMMIT_VARIABLE);
  if (commit && commit !== recorded) {
    await context.convex.setVariable(COMMIT_VARIABLE, commit);
    names.add(COMMIT_VARIABLE);
  } else if (!commit && names.has(COMMIT_VARIABLE)) {
    // What was recorded is no longer what runs.
    await context.convex.removeVariable(COMMIT_VARIABLE);
    names.delete(COMMIT_VARIABLE);
  }
}

/** Why deploying this checkout could lose something the server has, or null. */
async function replacementRisk(
  context: Context,
  deployed: string | undefined,
  local: string | null,
): Promise<string | null> {
  if (!local) {
    return "This folder is not a git checkout, so local changes and older code cannot be detected.";
  }
  if (!deployed) return null;
  if (await isAncestor(context.root, context.run, deployed.replace("-dirty", ""))) return null;
  return `The server runs ${shortCommit(deployed)}, which this checkout does not contain: it is newer, from another branch, or older than a shallow clone goes.`;
}

export async function runUpgrade(context: Context): Promise<boolean> {
  const problems = await toolProblems(context.root, context.run);
  if (problems.length > 0) throw new Error(problems.join("\n"));
  const linked = requireProject(context);
  announceTarget(context, linked);
  const local = await checkoutCommit(context.root, context.run);
  const changed = local?.endsWith("-dirty") === true;
  if (context.flags.dryRun) {
    context.log("Would deploy the backend and the web app, then run server:status.");
    if (changed && !context.flags.force) {
      context.log("This checkout has local changes, so it would be refused without --force.");
    }
    context.log("Nothing was changed.");
    return true;
  }
  if (changed && !context.flags.force) {
    throw new Error(
      "This checkout has local changes, and they would be deployed. Commit or remove them, or pass --force.",
    );
  }
  const names = await context.convex.variableNames();
  if (!names.has("BETTER_AUTH_SECRET")) {
    throw new Error("This deployment has no server on it yet. Run: bun run server:init");
  }
  const deployed = await variable(context.convex, names, COMMIT_VARIABLE);
  context.log(
    `Server: ${deployed ? shortCommit(deployed) : "unknown commit"}. This checkout: ${local ? shortCommit(local) : "not a git checkout"}.`,
  );
  const risk = await replacementRisk(context, deployed, local);
  if (risk && !context.flags.force) {
    throw new Error(`${risk} Pass --force to deploy this checkout anyway.`);
  }
  const retired = RETIRED_VARIABLES.filter((name) => names.has(name));
  await deploy(context, names);
  if (retired.length > 0) {
    await applyChanges(context, { set: {}, remove: retired });
    for (const name of retired) names.delete(name);
    describeRetired(context, retired, context.flags.dev ? "" : " --prod");
  }
  return checkServer(context, true);
}

if (import.meta.main) await main(runUpgrade, ["force"]);
