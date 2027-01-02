/**
 * The variables of Kaipu Cloud, the server the Kaipu team runs. Infisical holds them; `env:push`
 * and the release carry them to GitHub and to Convex. A self-hosted server uses `server:init`.
 */
import {
  getEnv,
  getLimits,
  getStorageEnv,
  MIN_SHARED_SECRET_LENGTH,
} from "../../../apps/cloud/convex/lib/env";
import type { Context } from "./context";
import { quoted } from "./convex";

export type Values = Record<string, string>;

/** Held by another service too. The server ignores a short one, which would turn its link off. */
const SHARED_SECRETS = [
  "OPS_API_SECRET",
  "WEB_PROXY_SECRET",
  "ADMIN_KIT_TOKEN",
  "ADMIN_KIT_SECRET",
];

interface Variable {
  required?: boolean;
  /** No secret: a GitHub variable instead of a secret, and readable in a log. */
  plain?: boolean;
}

/** By their name in Infisical. */
export const CLOUD_VARIABLES: Record<string, Variable> = {
  BETTER_AUTH_SECRET: { required: true },
  SITE_URL: { plain: true },
  SERVER_NAME: { required: true, plain: true },
  SIGNUP_MODE: { required: true, plain: true },
  ADMIN_USER_IDS: {},
  GOOGLE_CLIENT_ID: { plain: true },
  GOOGLE_CLIENT_SECRET: {},
  EMAIL_PROVIDER: { plain: true },
  RESEND_API_KEY: {},
  AUTH_EMAIL_FROM: { plain: true },
  AUTH_EMAIL_REPLY_TO: { plain: true },
  PLANS_ENFORCED: { plain: true },
  STORAGE_QUOTA_ENFORCED: { plain: true },
  OPS_API_SECRET: {},
  WEB_PROXY_SECRET: {},
  ADMIN_KIT_TOKEN: {},
  ADMIN_KIT_SECRET: {},
  // The server reads R2_ENDPOINT, which is made from this one.
  R2_ACCOUNT_ID: { required: true },
  R2_BUCKET: { required: true },
  R2_ACCESS_KEY_ID: { required: true },
  R2_SECRET_ACCESS_KEY: { required: true },
};

/** Retired names. Why: deployment/secrets-layout.md, Decisions. */
export const RETIRED_VARIABLES = ["SIGNUP_ALLOWED_EMAILS", "OPS_URL"];

/** Retired names that were GitHub variables rather than secrets. */
export const RETIRED_PLAIN = new Set(["OPS_URL"]);

/** The name in the GitHub `production` environment. Why: deployment/secrets-layout.md, Decisions. */
export const githubName = (name: string): string => `CLOUD_${name}`;

/** Only the variables of the list that have a value. Every secret one goes to the redactor. */
export function cloudValues(
  context: Pick<Context, "redactor">,
  source: Record<string, string | undefined>,
): Values {
  const values: Values = {};
  for (const [name, { plain }] of Object.entries(CLOUD_VARIABLES)) {
    const value = source[name]?.trim();
    if (!value) continue;
    values[name] = value;
    if (!plain) context.redactor.add(value);
  }
  return values;
}

/** The same values under the names the server reads. */
export function deploymentValues({ R2_ACCOUNT_ID, ...values }: Values): Values {
  return R2_ACCOUNT_ID
    ? { ...values, R2_ENDPOINT: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com` }
    : values;
}

/** What is wrong with a set of values, by the server's own rules, or null. No value is named. */
export function valuesProblem(values: Values): string | null {
  const missing = Object.entries(CLOUD_VARIABLES)
    .filter(([name, { required }]) => required && !values[name])
    .map(([name]) => name);
  if (missing.length > 0) return `missing ${missing.join(", ")}`;
  for (const [name, value] of Object.entries(values)) {
    try {
      quoted(value);
    } catch (error) {
      return `${name}: ${(error as Error).message}`;
    }
  }
  for (const name of SHARED_SECRETS) {
    const value = values[name];
    if (value !== undefined && value.length < MIN_SHARED_SECRET_LENGTH) {
      return `${name}: shorter than ${MIN_SHARED_SECRET_LENGTH} characters, so the server would ignore it`;
    }
  }
  // The server reads `process.env` and nothing else.
  const saved = process.env;
  try {
    process.env = {
      ...deploymentValues(values),
      CONVEX_SITE_URL: "https://example.convex.site",
    } as unknown as NodeJS.ProcessEnv;
    getEnv();
    getStorageEnv();
    getLimits();
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  } finally {
    process.env = saved;
  }
}

export interface Changes {
  set: Values;
  /** On the deployment and no longer in the source. Leaving one there would never revoke it. */
  remove: string[];
}

export function deploymentChanges(values: Values, names: Set<string>): Changes {
  const set = deploymentValues(values);
  const managed = Object.keys(CLOUD_VARIABLES)
    .filter((name) => name !== "R2_ACCOUNT_ID")
    .concat("R2_ENDPOINT")
    .concat(RETIRED_VARIABLES);
  return { set, remove: managed.filter((name) => names.has(name) && !set[name]) };
}

export async function applyChanges(context: Context, { set, remove }: Changes): Promise<void> {
  // Why they are emptied first: deployment/secrets-layout.md, Decisions.
  const emptied = Object.fromEntries(remove.map((name) => [name, ""]));
  await context.convex.setVariables({ ...set, ...emptied });
  for (const name of remove) await context.convex.removeVariable(name);
}

/** The names, so that a variable left out by a missing tag is seen before it matters. */
export function describeValues(context: Context, values: Values, remove: string[]): void {
  context.log(`Set: ${Object.keys(values).join(", ")}`);
  if (remove.length > 0) context.log(`Remove: ${remove.join(", ")}`);
  const absent = Object.keys(CLOUD_VARIABLES).filter((name) => !values[name]);
  if (absent.length > 0) context.log(`Not set, so off or at their default: ${absent.join(", ")}`);
}

export const inviteCommand = (convexFlag: string): string =>
  `cd apps/cloud && npx convex run${convexFlag} accessRules:invite '{"emails":["a@example.com"]}'`;

export function describeRetired(context: Context, remove: string[], convexFlag: string): void {
  for (const name of remove.filter((name) => RETIRED_VARIABLES.includes(name))) {
    if (name === "SIGNUP_ALLOWED_EMAILS") {
      context.log(
        `${name} was removed: its addresses are not carried over. Invite them: ${inviteCommand(convexFlag)}`,
      );
    } else {
      context.log(`${name} was removed.`);
    }
  }
}
