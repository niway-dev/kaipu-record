#!/usr/bin/env bun
/**
 * `bun run server:init`: creates a Kaipu server, or continues one that was left halfway. It keeps
 * no state of its own: what is already done is what Convex and R2 report.
 *
 * Flags: --dev (development deployment), --yes (keep current and default answers), --dry-run,
 * --jurisdiction <name> (an R2 bucket restricted to one region, such as eu).
 */
import { randomBytes } from "node:crypto";

import { z } from "zod";

import { announceTarget, type Context, main, refuseRedirect } from "./lib/context";
import type { InviteResult } from "./lib/convex";
import { MissingAnswerError } from "./lib/prompts";
import { type Account, corsAllows, probeBucket, r2Endpoint, tokenPage, Wrangler } from "./lib/r2";
import {
  describeProject,
  discoveryProblem,
  eventually,
  healthProblem,
  type LinkedProject,
  linkedProject,
  publicUrl,
  storedBucket,
  toolProblems,
  variable,
} from "./lib/state";
import { inviteCommand } from "./lib/variables";
import { deploy } from "./upgrade";

const PLAN = [
  "Link a Convex project (convex login and convex init when needed).",
  "Ask for the server name, and optionally Google and Resend.",
  "Generate BETTER_AUTH_SECRET, unless the server already has one.",
  "Prepare the R2 bucket with wrangler: create it, set CORS, then ask for its two S3 keys.",
  "Upload, read and delete a small object to prove the keys.",
  "Set the variables, deploy the backend and the web app.",
  "Read the discovery document and the health check, then invite the first addresses.",
  "Print the address and how to invite more people.",
];

export async function runInit(context: Context): Promise<boolean> {
  const problems = await toolProblems(context.root, context.run);
  if (problems.length > 0) throw new Error(problems.join("\n"));
  context.log(`✔ Bun ${Bun.version}, Node and the repository's dependencies`);

  if (context.flags.dryRun) {
    refuseRedirect(context);
    const linked = linkedProject(context.root);
    if (linked) announceTarget(context, linked);
    else context.log("Target: no Convex project is linked to this checkout.");
    context.log(PLAN.map((step, index) => `${index + 1}. ${step}`).join("\n"));
    context.log("Nothing was changed.");
    return true;
  }

  const linked = await linkProject(context);
  const { site, cloud } = await context.convex.urls();
  const names = await context.convex.variableNames();
  const url = await publicUrl(context.convex, names, site);

  /** Sets a variable unless it already has that value. A secret is never read back to compare. */
  const save: Save = async (name, value, options) => {
    if (!options?.secret && value === (await variable(context.convex, names, name))) return;
    await context.convex.setVariable(name, value);
    names.add(name);
    context.log(`✔ Set ${name}`);
  };

  await askName(context, names, save);
  const allowlist = await setSignupMode(context, names, save);
  await askGoogle(context, names, url, save);
  await askEmail(context, names, save);

  if (names.has("BETTER_AUTH_SECRET")) {
    context.log("✔ BETTER_AUTH_SECRET is set. It is never replaced: a new one signs everyone out.");
  } else {
    const secret = randomBytes(32).toString("base64");
    context.redactor.add(secret);
    await save("BETTER_AUTH_SECRET", secret, { secret: true });
  }

  await prepareStorage(context, names, url, new URL(cloud).hostname.split(".")[0]!, save);

  await deploy(context, names);

  const delay = context.retryDelayMs;
  // The deployment's own address: what `SITE_URL` points to may not be in front of it yet.
  const failure =
    (await eventually(() => discoveryProblem(site), delay)) ??
    (await eventually(() => healthProblem(site), delay));
  if (failure) {
    context.log(`✖ ${failure}`);
    context.log("The server is deployed but does not answer yet. Run: bun run server:status");
    return false;
  }

  const flag = context.flags.dev ? " --dev" : "";
  const convexFlag = context.flags.dev ? "" : " --prod";
  if (allowlist) await inviteAddresses(context, convexFlag);
  context.log(
    [
      "",
      `Your Kaipu server is ready: ${url}`,
      allowlist
        ? `Create your account now: ${url}/auth/signup`
        : `Anyone can create an account: ${url}/auth/signup`,
      allowlist ? `Invite more people: ${inviteCommand(convexFlag)}` : null,
      `Desktop app: Settings → Server → Add a server → ${url}`,
      `Google redirect URI: ${url}/api/auth/callback/google`,
      "Convex free plan: what runs out first is 1 GB of outgoing traffic a month or 1 million",
      "function calls. Videos do not count, because they are served by R2.",
      "https://docs.convex.dev/production/state/limits",
      `Check it at any time: bun run server:status${flag}`,
      `Linked project: ${describeProject(linked)}`,
    ]
      .filter((line): line is string => line !== null)
      .join("\n"),
  );
  return true;
}

async function linkProject(context: Context): Promise<LinkedProject> {
  // Before `convex login` and `convex init`, which the same variables would mislead.
  refuseRedirect(context);
  if (!(await context.convex.loggedIn())) {
    if (!context.prompter.interactive) {
      throw new Error(
        "Not signed in to Convex, and there is no terminal. Run this in a terminal once.",
      );
    }
    await context.convex.login();
  }
  let linked = linkedProject(context.root);
  if (!linked) {
    if (!context.prompter.interactive) {
      throw new Error(
        "No Convex project is linked, and choosing one needs a terminal. Run this in a terminal once.",
      );
    }
    context.log("Choose or create the Convex project for this server.");
    await context.convex.chooseProject();
    linked = linkedProject(context.root);
    if (!linked) throw new Error("No project was linked. Run again to choose one.");
  } else {
    context.log(
      "Using the linked project. For another one, delete CONVEX_DEPLOYMENT from apps/cloud/.env.local.",
    );
  }
  announceTarget(context, linked);
  return linked;
}

type Save = (name: string, value: string, options?: { secret: boolean }) => Promise<void>;

async function askName(context: Context, names: Set<string>, save: Save): Promise<void> {
  const current = await variable(context.convex, names, "SERVER_NAME");
  await save(
    "SERVER_NAME",
    await context.prompter.text("Server name", { fallback: current ?? "Kaipu" }),
  );
}

const MAX_INVITES = 50;
const inviteEmail = z.email();

function emailProblem(answer: string): string | null {
  const emails = splitEmails(answer);
  if (emails.length === 0) return "Give at least one email, or nobody can create an account.";
  if (emails.length > MAX_INVITES) return `Give at most ${MAX_INVITES} email addresses at a time.`;
  const wrong = emails.filter((email) => !inviteEmail.safeParse(email.toLowerCase()).success);
  return wrong.length > 0 ? `Not an email address: ${wrong.join(", ")}` : null;
}

function splitEmails(value: string): string[] {
  return value
    .split(",")
    .map((email) => email.trim())
    .filter((email) => email !== "");
}

/** Why invitations come after the deploy: features/self-hosting.md, Decisions. */
async function setSignupMode(context: Context, names: Set<string>, save: Save): Promise<boolean> {
  const mode = await variable(context.convex, names, "SIGNUP_MODE");
  if (mode === "open") {
    context.log("Anyone can create an account (SIGNUP_MODE=open). Left as it is.");
    return false;
  }
  await save("SIGNUP_MODE", "allowlist");
  return true;
}

async function inviteAddresses(context: Context, convexFlag: string): Promise<InviteResult[]> {
  const anyone = await context.convex.hasAnyone();
  let answer: string;
  if (anyone) {
    answer = await context.prompter.text("More email addresses to invite, comma separated", {
      fallback: "",
      problem: (value) => (value.trim() === "" ? null : emailProblem(value)),
    });
  } else {
    if (!context.prompter.interactive) {
      const devFlag = context.flags.dev ? " --dev" : "";
      throw new Error(
        `The server is deployed, but nobody can sign up yet. Run: bun run server:init${devFlag} in a terminal, or invite an address: ${inviteCommand(convexFlag)}`,
      );
    }
    answer = await context.prompter.text("Email addresses that can sign up, comma separated", {
      problem: emailProblem,
    });
  }
  const emails = splitEmails(answer);
  if (emails.length === 0) {
    context.log("No new addresses to invite.");
    return [];
  }
  let results: InviteResult[];
  try {
    results = await context.convex.invite(emails);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `The server is deployed, but inviting failed: ${detail}\nInvite an address: ${inviteCommand(convexFlag)}`,
    );
  }
  for (const { email, result } of results) {
    const text = {
      invited: "Invited",
      already_invited: "Already invited",
      has_account: "Already has an account",
      blocked: "Blocked, so not invited",
    }[result];
    context.log(`${result === "blocked" ? "✖" : "✔"} ${text}: ${email}`);
  }
  return results;
}

async function askGoogle(
  context: Context,
  names: Set<string>,
  url: string,
  save: Save,
): Promise<void> {
  const configured = names.has("GOOGLE_CLIENT_ID") || names.has("GOOGLE_CLIENT_SECRET");
  if (!configured && !(await context.prompter.confirm("Set up Google sign-in?", false))) return;
  context.log(
    `Register this redirect URI in the Google Cloud console:\n  ${url}/api/auth/callback/google`,
  );
  const id = await context.prompter.text("Google client id", {
    fallback: await variable(context.convex, names, "GOOGLE_CLIENT_ID"),
  });
  const secret = await context.prompter.secret(
    "Google client secret",
    names.has("GOOGLE_CLIENT_SECRET"),
  );
  if (secret === null) {
    await save("GOOGLE_CLIENT_ID", id);
    return;
  }
  context.redactor.add(secret);
  // In one change: a server that has only one of the two answers every request with a 503.
  await context.convex.setVariables({ GOOGLE_CLIENT_ID: id, GOOGLE_CLIENT_SECRET: secret });
  names.add("GOOGLE_CLIENT_ID").add("GOOGLE_CLIENT_SECRET");
  context.log("✔ Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET");
}

async function askEmail(context: Context, names: Set<string>, save: Save): Promise<void> {
  const configured = (await variable(context.convex, names, "EMAIL_PROVIDER")) === "resend";
  const wanted =
    configured ||
    (await context.prompter.confirm(
      "Send verification and password reset emails with Resend?",
      false,
    ));
  if (!wanted) {
    context.log(
      "No email provider: nobody can reset a password, and addresses are not verified. Create your account as soon as the server is ready, before someone else uses your address.",
    );
    return;
  }
  const key = await context.prompter.secret("Resend API key", names.has("RESEND_API_KEY"));
  if (key !== null) context.redactor.add(key);
  const from = await context.prompter.text("Sender, such as Kaipu <noreply@example.com>", {
    fallback: await variable(context.convex, names, "AUTH_EMAIL_FROM"),
  });
  if (key !== null) await save("RESEND_API_KEY", key, { secret: true });
  await save("AUTH_EMAIL_FROM", from);
  // Last, so that a run stopped here does not leave a provider without its key.
  await save("EMAIL_PROVIDER", "resend");
}

function bucketNameProblem(name: string): string | null {
  return /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(name)
    ? null
    : "A bucket name is 3 to 63 lowercase letters, digits and hyphens.";
}

async function chooseAccount(
  context: Context,
  wrangler: Wrangler,
  currentEndpoint: string | undefined,
): Promise<Account> {
  let accounts = await wrangler.accounts();
  if (accounts.length === 0) {
    if (!context.prompter.interactive) {
      throw new Error(
        "Not signed in to Cloudflare, and there is no terminal. Run this in a terminal once.",
      );
    }
    await wrangler.login();
    accounts = await wrangler.accounts();
    if (accounts.length === 0) throw new Error("wrangler reports no Cloudflare account.");
  }
  const known = accounts.find((account) => currentEndpoint?.includes(account.id));
  if (known) return known;
  if (accounts.length === 1) return accounts[0]!;
  await wrangler.showAccounts();
  const id = await context.prompter.text("Cloudflare account id", {
    problem: (answer) =>
      accounts.some((account) => account.id === answer) ? null : "Not one of your account ids.",
  });
  return accounts.find((account) => account.id === id)!;
}

async function prepareStorage(
  context: Context,
  names: Set<string>,
  url: string,
  deploymentName: string,
  save: Save,
): Promise<void> {
  const current = await storedBucket(context.convex, names, context.redactor);
  if (current) {
    const problem = await probeBucket(current, context.redactor);
    if (!problem) {
      context.log(`✔ R2 bucket ${current.bucket}: upload, read and delete work`);
      return;
    }
    context.log(`✖ R2 bucket ${current.bucket}: ${problem}`);
  }
  // Only a person can bring new keys, so fail before touching the bucket.
  if (!context.prompter.interactive) throw new MissingAnswerError("Access Key ID", false);

  context.log(
    "\nVideos are stored in a Cloudflare R2 bucket. R2 has to be enabled on your Cloudflare account first, which asks for a payment method: https://developers.cloudflare.com/r2/api/tokens/",
  );
  const endpointNow = await variable(context.convex, names, "R2_ENDPOINT");
  const jurisdiction =
    context.flags.jurisdiction ??
    endpointNow?.match(/^https:\/\/[0-9a-f]{32}\.([a-z]+)\.r2\./)?.[1];
  const wrangler = new Wrangler(context.root, context.run, context.redactor, jurisdiction);
  const account = await chooseAccount(context, wrangler, endpointNow);
  wrangler.useAccount(account.id);

  context.log("Give this bucket to one server only: a daily job deletes objects it does not know.");
  const bucket = await context.prompter.text("Bucket name", {
    fallback: (await variable(context.convex, names, "R2_BUCKET")) ?? `kaipu-${deploymentName}`,
    problem: bucketNameProblem,
  });
  const created = await wrangler.ensureBucket(bucket);
  context.log(created ? `✔ Created the bucket ${bucket}` : `✔ The bucket ${bucket} exists`);

  const origin = new URL(url).origin;
  const rules = await wrangler.corsRules(bucket);
  if (corsAllows(rules, origin)) {
    context.log(`✔ CORS already allows ${origin}`);
  } else {
    if (rules) {
      context.log(`The bucket has other CORS rules:\n${rules.trim()}`);
      const replace = await context.prompter.confirm(
        `Replace them with one rule for ${origin}?`,
        false,
      );
      if (!replace) {
        throw new Error(
          `Uploads from the web app need a CORS rule allowing GET, HEAD and PUT from ${origin}. Add it to the bucket and run again.`,
        );
      }
    }
    await wrangler.setCors(bucket, origin);
    context.log(`✔ CORS allows GET, HEAD and PUT from ${origin}`);
  }

  const page = tokenPage(account.id);
  context.log(
    [
      "\nCreate the S3 keys for the bucket. This cannot be done from here.",
      `  1. Open ${page}`,
      "  2. Create an API token with the permission Object Read & Write.",
      `  3. Limit it to the bucket ${bucket}.`,
      "  4. Copy its Access Key ID and its Secret Access Key. They are shown once.",
    ].join("\n"),
  );
  if (context.prompter.interactive) await openBrowser(context, page);

  const endpoint = r2Endpoint(account.id, jurisdiction);
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const accessKeyId = (await context.prompter.secret("Access Key ID", false))!;
    const secretAccessKey = (await context.prompter.secret("Secret Access Key", false))!;
    context.redactor.add(accessKeyId);
    context.redactor.add(secretAccessKey);
    const problem = await probeBucket(
      { endpoint, bucket, accessKeyId, secretAccessKey },
      context.redactor,
    );
    if (problem) {
      context.log(`✖ ${problem}`);
      continue;
    }
    context.log("✔ R2 upload, read and delete work");
    await save("R2_ENDPOINT", endpoint);
    await save("R2_BUCKET", bucket);
    await save("R2_ACCESS_KEY_ID", accessKeyId, { secret: true });
    await save("R2_SECRET_ACCESS_KEY", secretAccessKey, { secret: true });
    return;
  }
  throw new Error("The keys did not work three times. Run again when you have new ones.");
}

/** Best effort: the address is already on screen. */
async function openBrowser(context: Context, url: string): Promise<void> {
  const opener =
    process.platform === "darwin"
      ? ["open"]
      : process.platform === "win32"
        ? ["cmd", "/c", "start", ""]
        : ["xdg-open"];
  // Not waited for: an opener that stays in the foreground would hold back the next question.
  await context.run([...opener, url], { cwd: context.root, background: true });
}

if (import.meta.main) await main(runInit, ["jurisdiction"]);
