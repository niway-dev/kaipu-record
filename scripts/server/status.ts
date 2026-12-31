#!/usr/bin/env bun
/**
 * `bun run server:status`: checks the linked server. Exit 0 only when every check passes.
 *
 * The checks ask the deployment's own address. `SITE_URL` can be a website in front of it, which
 * can be down while the server is fine, and can answer while the server is not; so whether it
 * answers is only reported.
 *
 * Flags: --dev (development deployment), --dry-run (list the checks without running them).
 */
import { announceTarget, type Context, main, requireProject } from "./lib/context";
import { probeBucket } from "./lib/r2";
import {
  checkoutCommit,
  COMMIT_VARIABLE,
  discoveryProblem,
  eventually,
  healthProblem,
  missingVariables,
  publicUrl,
  shortCommit,
  storedBucket,
  toolProblems,
  variable,
  webProblem,
} from "./lib/state";

const CHECKS = [
  "Deployment reachable",
  "Required variables",
  "R2 upload, read and delete",
  "Discovery document",
  "API health",
  "Web app",
  "Deployed version",
] as const;

type Check = (typeof CHECKS)[number];

export async function runStatus(context: Context): Promise<boolean> {
  const problems = await toolProblems(context.root, context.run);
  if (problems.length > 0) throw new Error(problems.join("\n"));
  const linked = requireProject(context);
  announceTarget(context, linked);
  if (context.flags.dryRun) {
    context.log(`Would check: ${CHECKS.join(", ")}. Nothing was checked.`);
    return true;
  }
  return checkServer(context);
}

/**
 * The checks alone, for a command that has already checked the tools and announced its target.
 * `justDeployed`: this checkout was deployed a moment ago, so its local changes are the server's.
 */
export async function checkServer(context: Context, justDeployed = false): Promise<boolean> {
  let ok = true;
  const report = (check: Check, problem: string | null) => {
    if (problem) ok = false;
    context.log(problem ? `✖ ${check}: ${problem}` : `✔ ${check}`);
  };

  let site: string;
  let names: Set<string>;
  try {
    ({ site } = await context.convex.urls());
    names = await context.convex.variableNames();
    report("Deployment reachable", null);
  } catch (error) {
    // Nothing else can be asked of a deployment that does not answer.
    report("Deployment reachable", error instanceof Error ? error.message : String(error));
    return false;
  }
  const url = await publicUrl(context.convex, names, site);

  const missing = await missingVariables(context.convex, names);
  report("Required variables", missing.length > 0 ? `missing ${missing.join(", ")}` : null);

  const bucket = await storedBucket(context.convex, names, context.redactor);
  report(
    "R2 upload, read and delete",
    bucket ? await probeBucket(bucket, context.redactor) : "no bucket is configured",
  );

  const delay = context.retryDelayMs;
  report("Discovery document", await eventually(() => discoveryProblem(site), delay, 3));
  report("API health", await eventually(() => healthProblem(site), delay, 3));
  report("Web app", await eventually(() => webProblem(site), delay, 3));
  if (url !== site) {
    const problem = await discoveryProblem(url);
    context.log(
      problem
        ? `ℹ Public address, not part of the result: ${problem}`
        : `ℹ Public address: ${url} answers`,
    );
  }

  const deployed = await variable(context.convex, names, COMMIT_VARIABLE);
  const local = await checkoutCommit(context.root, context.run);
  report("Deployed version", versionProblem(deployed, local, justDeployed));

  context.log(ok ? `\nThe server at ${site} is fine.` : `\nThe server at ${site} needs attention.`);
  return ok;
}

export function versionProblem(
  deployed: string | undefined,
  local: string | null,
  justDeployed = false,
): string | null {
  if (!deployed) return "unknown: this server was not deployed by server:init or server:upgrade";
  if (!local) return "this folder is not a git checkout, so there is nothing to compare with";
  if (deployed === local) {
    if (justDeployed || !local.endsWith("-dirty")) return null;
    return "the server was deployed with local changes and this checkout has some, and they cannot be compared. Commit them, then run: bun run server:upgrade";
  }
  if (deployed.replace("-dirty", "") !== local.replace("-dirty", "")) {
    return `the server runs ${shortCommit(deployed)} and this checkout is ${shortCommit(local)}. Run: bun run server:upgrade`;
  }
  return deployed.endsWith("-dirty")
    ? "the server was deployed with local changes that this checkout does not have. Run: bun run server:upgrade"
    : "this checkout has local changes that the server does not have";
}

if (import.meta.main) await main(runStatus);
