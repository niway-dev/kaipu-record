#!/usr/bin/env bun
/**
 * What `release-cloud.yml` runs: configures the deployment that `CONVEX_DEPLOY_KEY` belongs to from
 * the environment, deploys this checkout to it and checks the result.
 *
 * `--dev` accepts a development key instead of a production one, to rehearse a release.
 */
import {
  SERVER_DISCOVERY_PATH,
  serverDiscoverySchema,
} from "../../packages/domain/src/schemas/server-discovery";
import { type Context, main } from "./lib/context";
import { ConvexCli } from "./lib/convex";
import { eventually, publicUrl, toolProblems } from "./lib/state";
import {
  applyChanges,
  cloudValues,
  deploymentChanges,
  describeRetired,
  describeValues,
  RETIRED_VARIABLES,
  type Values,
  valuesProblem,
} from "./lib/variables";
import { checkServer } from "./status";
import { deploy } from "./upgrade";

/** Whether the server came up with the sign-in options these values ask for, or what differs. */
export async function configurationProblem(url: string, values: Values): Promise<string | null> {
  const response = await fetch(`${url}${SERVER_DISCOVERY_PATH}`, {
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null);
  if (!response?.ok) return "the discovery document did not answer";
  const document = serverDiscoverySchema.safeParse(await response.json().catch(() => null));
  if (!document.success) return "the discovery document is not valid";
  const { signup, authMethods } = document.data;
  if (signup !== values.SIGNUP_MODE) return `sign-up is ${signup}, not ${values.SIGNUP_MODE}`;
  const google = values.GOOGLE_CLIENT_ID !== undefined;
  return authMethods.google === google ? null : `Google sign-in is ${google ? "off" : "on"}`;
}

export async function runRelease(base: Context): Promise<boolean> {
  const kind = base.flags.dev ? "dev" : "prod";
  const key = base.env.CONVEX_DEPLOY_KEY?.trim();
  if (key) base.redactor.add(key);
  if (!key?.startsWith(`${kind}:`)) {
    throw new Error(`CONVEX_DEPLOY_KEY must be the deploy key of a ${kind} deployment.`);
  }
  const context: Context = {
    ...base,
    convex: new ConvexCli(base.root, base.run, base.redactor, "key"),
  };
  const problems = await toolProblems(context.root, context.run);
  if (problems.length > 0) throw new Error(problems.join("\n"));

  // Before anything changes: an empty GitHub environment would otherwise unset the whole server.
  const values = cloudValues(context, context.env);
  const problem = valuesProblem(values);
  if (problem) {
    throw new Error(
      `${problem}. Set it in Infisical, then run: bun env:push prod. Nothing was changed.`,
    );
  }
  const { site } = await context.convex.urls();
  const names = await context.convex.variableNames();
  const changes = deploymentChanges(values, names);
  context.log(`Target: ${site}`);
  describeValues(context, values, changes.remove);
  if (context.flags.dryRun) {
    context.log("Nothing was changed.");
    return true;
  }

  const retired = changes.remove.filter((name) => RETIRED_VARIABLES.includes(name));
  const before = {
    set: changes.set,
    remove: changes.remove.filter((name) => !retired.includes(name)),
  };
  await deploy(context, names, async () => {
    context.log("Setting the variables…");
    await applyChanges(context, before);
    for (const name of Object.keys(before.set)) names.add(name);
    for (const name of before.remove) names.delete(name);
  });
  if (retired.length > 0) {
    await applyChanges(context, { set: {}, remove: retired });
    for (const name of retired) names.delete(name);
    describeRetired(context, retired, context.flags.dev ? "" : " --prod");
  }

  const healthy = await checkServer(context, true);
  const url = await publicUrl(context.convex, names, site);
  const wrong = await eventually(() => configurationProblem(url, values), context.retryDelayMs, 3);
  context.log(wrong ? `✖ Sign-in options: ${wrong}` : "✔ Sign-in options");
  return healthy && !wrong;
}

if (import.meta.main) await main(runRelease);
