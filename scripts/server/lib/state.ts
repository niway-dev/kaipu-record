/**
 * What is true about this server right now. Nothing is stored locally: the linked project is what
 * `convex` wrote in `apps/cloud/.env.local`, and everything else is what the deployment reports.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  SERVER_DISCOVERY_PATH,
  SERVER_PROTOCOL_VERSION,
  serverDiscoverySchema,
} from "../../../packages/domain/src/schemas/server-discovery";
import { cloudBin, cloudDir, type ConvexCli } from "./convex";
import type { Bucket } from "./r2";
import type { Redactor } from "./redact";
import type { Runner } from "./run";

export interface LinkedProject {
  /** Such as `dev:happy-otter-123`. */
  deployment: string;
  team: string | null;
  project: string | null;
  /** A backend on this machine, which has no production deployment to serve anyone. */
  local: boolean;
}

export function linkedProject(root: string): LinkedProject | null {
  const file = join(cloudDir(root), ".env.local");
  if (!existsSync(file)) return null;
  const line = readFileSync(file, "utf8").match(/^CONVEX_DEPLOYMENT=([^\s#]+)(.*)$/m);
  if (!line) return null;
  const comment = line[2]?.match(/#\s*team:\s*([^,]+),\s*project:\s*(\S+)/);
  const deployment = line[1]!;
  return {
    deployment,
    team: comment?.[1]?.trim() ?? null,
    project: comment?.[2] ?? null,
    local: /^(anonymous|local):/.test(deployment),
  };
}

export function describeProject(linked: LinkedProject): string {
  return linked.project
    ? `${linked.project} (team ${linked.team}, ${linked.deployment})`
    : linked.deployment;
}

const MIN_NODE_MAJOR = 20;

/** Checks the tools and never installs them: one line per problem, with the command to run. */
export async function toolProblems(root: string, run: Runner): Promise<string[]> {
  const problems: string[] = [];
  const node = await run(["node", "--version"], { cwd: root });
  const major = Number(node.stdout.match(/^v(\d+)\./)?.[1]);
  if (node.code !== 0 || !(major >= MIN_NODE_MAJOR)) {
    problems.push(`Node ${MIN_NODE_MAJOR} or newer is needed. Install it from https://nodejs.org`);
  }
  const missing = ["convex", "static-hosting", "wrangler"].filter(
    (name) => !existsSync(cloudBin(root, name)),
  );
  if (missing.length > 0) {
    problems.push(`The repository is not installed (no ${missing.join(", ")}). Run: bun install`);
  }
  return problems;
}

/** The variable where `init` and `upgrade` record the commit they deployed. */
export const COMMIT_VARIABLE = "KAIPU_DEPLOYED_COMMIT";

/** This checkout's commit, ending in `-dirty` when it has local changes. Null outside git. */
export async function checkoutCommit(root: string, run: Runner): Promise<string | null> {
  const head = await run(["git", "rev-parse", "HEAD"], { cwd: root });
  if (head.code !== 0) return null;
  return `${head.stdout.trim()}${(await hasLocalChanges(root, run)) ? "-dirty" : ""}`;
}

export async function hasLocalChanges(root: string, run: Runner): Promise<boolean> {
  const status = await run(["git", "status", "--porcelain"], { cwd: root });
  if (status.code !== 0) throw new Error("git could not report the state of this checkout.");
  return status.stdout.trim() !== "";
}

/** A variable's value, or undefined when the deployment does not have it. */
export async function variable(
  convex: ConvexCli,
  names: Set<string>,
  name: string,
): Promise<string | undefined> {
  if (!names.has(name)) return undefined;
  return (await convex.getVariable(name)) || undefined;
}

/** The address people use: `SITE_URL` when the operator set one, else the deployment's own. */
export async function publicUrl(
  convex: ConvexCli,
  names: Set<string>,
  site: string,
): Promise<string> {
  return ((await variable(convex, names, "SITE_URL")) ?? site).replace(/\/+$/, "");
}

export const STORAGE_VARIABLES = [
  "R2_ENDPOINT",
  "R2_BUCKET",
  "R2_ACCESS_KEY_ID",
  "R2_SECRET_ACCESS_KEY",
] as const;

/** The bucket the deployment is configured with, or null when any of its variables is missing. */
export async function storedBucket(
  convex: ConvexCli,
  names: Set<string>,
  redactor: Redactor,
): Promise<Bucket | null> {
  const [endpoint, bucket, accessKeyId, secretAccessKey] = await Promise.all(
    STORAGE_VARIABLES.map((name) => variable(convex, names, name)),
  );
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) return null;
  redactor.add(accessKeyId);
  redactor.add(secretAccessKey);
  return { endpoint, bucket, accessKeyId, secretAccessKey };
}

/** The variables a working server needs and this one does not have. Names only. */
export async function missingVariables(convex: ConvexCli, names: Set<string>): Promise<string[]> {
  const required: string[] = ["BETTER_AUTH_SECRET", ...STORAGE_VARIABLES];
  if ((await variable(convex, names, "SIGNUP_MODE")) !== "open") {
    required.push("SIGNUP_ALLOWED_EMAILS");
  }
  if (names.has("GOOGLE_CLIENT_ID") || names.has("GOOGLE_CLIENT_SECRET")) {
    required.push("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET");
  }
  if ((await variable(convex, names, "EMAIL_PROVIDER")) === "resend") {
    required.push("RESEND_API_KEY", "AUTH_EMAIL_FROM");
  }
  return required.filter((name) => !names.has(name));
}

async function get(url: string): Promise<Response> {
  return fetch(url, { signal: AbortSignal.timeout(15_000) });
}

function failure(url: string, error: unknown): string {
  return `${url} could not be reached: ${error instanceof Error ? error.message : String(error)}`;
}

export async function discoveryProblem(site: string): Promise<string | null> {
  const url = `${site}${SERVER_DISCOVERY_PATH}`;
  try {
    const response = await get(url);
    if (!response.ok) return `${url} answered ${response.status}.`;
    const document = serverDiscoverySchema.safeParse(await response.json());
    if (!document.success) return `${url} is not a Kaipu discovery document.`;
    if (document.data.protocolVersion !== SERVER_PROTOCOL_VERSION) {
      return `The server speaks protocol ${document.data.protocolVersion} and this checkout speaks ${SERVER_PROTOCOL_VERSION}. Run: bun run server:upgrade`;
    }
    return null;
  } catch (error) {
    return failure(url, error);
  }
}

export async function healthProblem(site: string): Promise<string | null> {
  const url = `${site}/api/v1/health`;
  try {
    const response = await get(url);
    return response.ok ? null : `${url} answered ${response.status}.`;
  } catch (error) {
    return failure(url, error);
  }
}

export async function webProblem(site: string): Promise<string | null> {
  try {
    const response = await get(`${site}/`);
    const html = response.headers.get("content-type")?.includes("text/html");
    return response.ok && html ? null : `${site}/ does not serve the web app (${response.status}).`;
  } catch (error) {
    return failure(`${site}/`, error);
  }
}

/** A deploy takes a moment to be served, so a check right after one is repeated before it fails. */
export async function eventually(
  check: () => Promise<string | null>,
  delayMs: number,
  attempts = 5,
): Promise<string | null> {
  let problem = await check();
  for (let attempt = 1; problem && attempt < attempts; attempt += 1) {
    await Bun.sleep(delayMs);
    problem = await check();
  }
  return problem;
}
