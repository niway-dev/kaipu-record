#!/usr/bin/env bun
/**
 * `bun run server:upgrade`: deploys this checkout to the linked server, then checks it.
 *
 * Flags: --dev (development deployment), --force (deploy with local changes), --dry-run.
 */
import { type Context, main, requireProject, targetLine } from "./lib/context";
import {
  checkoutCommit,
  COMMIT_VARIABLE,
  hasLocalChanges,
  toolProblems,
  variable,
} from "./lib/state";
import { runStatus } from "./status";

/** The backend, then the web app, then a note on the deployment of which commit it runs. */
export async function deploy(context: Context, names: Set<string>): Promise<void> {
  context.log("Deploying the backend…");
  await context.convex.deployBackend();
  context.log("Building and uploading the web app…");
  await context.convex.deployWeb();
  const commit = await checkoutCommit(context.root, context.run);
  if (commit && commit !== (await variable(context.convex, names, COMMIT_VARIABLE))) {
    await context.convex.setVariable(COMMIT_VARIABLE, commit);
    names.add(COMMIT_VARIABLE);
  }
}

export async function runUpgrade(context: Context): Promise<boolean> {
  const problems = await toolProblems(context.root, context.run);
  if (problems.length > 0) throw new Error(problems.join("\n"));
  const linked = requireProject(context);
  context.log(targetLine(context, linked));
  const changed = await hasLocalChanges(context.root, context.run);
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
  await deploy(context, names);
  return runStatus(context);
}

if (import.meta.main) await main(runUpgrade, ["force"]);
