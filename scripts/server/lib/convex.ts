/** The `convex` and `static-hosting` commands, run against one deployment. */
import { join } from "node:path";

import type { Redactor } from "./redact";
import type { Runner, RunResult } from "./run";

export function cloudDir(root: string): string {
  return join(root, "apps/cloud");
}

export function cloudBin(root: string, name: string): string {
  return join(cloudDir(root), "node_modules/.bin", name);
}

/** Quoted so that `convex` reads the value back exactly: it takes these quotes literally. */
export function quoted(value: string): string {
  const quote = ["'", "`"].find((candidate) => !value.includes(candidate));
  if (!quote || /[\r\n]/.test(value)) {
    throw new Error("A value cannot contain a line break, or both kinds of quote.");
  }
  return `${quote}${value}${quote}`;
}

export class CommandError extends Error {
  constructor(what: string, result: RunResult, redactor: Redactor) {
    const output = `${result.stderr}\n${result.stdout}`.trim();
    super(redactor.text(`${what} failed (exit ${result.code}).${output ? `\n${output}` : ""}`));
    this.name = "CommandError";
  }
}

/**
 * `key` is whatever deployment `CONVEX_DEPLOY_KEY` in the environment belongs to: the key alone
 * selects it, so the commands name none.
 */
export type DeploymentTarget = "production" | "development" | "key";

export interface InviteResult {
  email: string;
  result: "invited" | "already_invited" | "has_account" | "blocked";
}

export class ConvexCli {
  constructor(
    private readonly root: string,
    private readonly run: Runner,
    private readonly redactor: Redactor,
    private readonly deployment: DeploymentTarget,
  ) {}

  private get target(): string[] {
    return this.deployment === "production" ? ["--prod"] : [];
  }

  private convex(args: string[], input?: string): Promise<RunResult> {
    return this.run([cloudBin(this.root, "convex"), ...args], {
      cwd: cloudDir(this.root),
      input,
    });
  }

  private async checked(what: string, args: string[], input?: string): Promise<string> {
    const result = await this.convex(args, input);
    if (result.code !== 0) throw new CommandError(what, result, this.redactor);
    return result.stdout;
  }

  async loggedIn(): Promise<boolean> {
    return (await this.convex(["login", "status"])).code === 0;
  }

  async login(): Promise<void> {
    await this.talk("convex login", ["login"]);
  }

  /** Lets the person choose or create the project. Pushes no code. */
  async chooseProject(): Promise<void> {
    await this.talk("convex init", ["init"]);
  }

  private async talk(what: string, args: string[]): Promise<void> {
    const result = await this.run([cloudBin(this.root, "convex"), ...args], {
      cwd: cloudDir(this.root),
      interactive: true,
    });
    if (result.code !== 0) throw new CommandError(what, result, this.redactor);
  }

  /** The deployment's own addresses. Works before any code is deployed. */
  async urls(): Promise<{ site: string; cloud: string }> {
    const out = await this.checked("Reaching the deployment", [
      "run",
      ...this.target,
      "--inline-query",
      "return { site: process.env.CONVEX_SITE_URL, cloud: process.env.CONVEX_CLOUD_URL }",
    ]);
    const parsed = JSON.parse(out) as { site?: unknown; cloud?: unknown };
    if (typeof parsed.site !== "string" || typeof parsed.cloud !== "string") {
      throw new Error("The deployment did not report its addresses.");
    }
    return { site: parsed.site.replace(/\/+$/, ""), cloud: parsed.cloud };
  }

  async hasAnyone(): Promise<boolean> {
    const out = await this.checked("Reading the sign-up state", [
      "run",
      ...this.target,
      "accessRules:hasAnyone",
    ]);
    const parsed = JSON.parse(out) as unknown;
    if (typeof parsed !== "boolean") {
      throw new Error("The deployment did not report whether anyone can sign up.");
    }
    return parsed;
  }

  /** Moves the invitations a server from before Admin Kit's People still holds, if any. */
  async moveInvitations(): Promise<void> {
    await this.checked("Moving the invitations", [
      "run",
      ...this.target,
      "accessRules:moveInvitations",
    ]);
  }

  async invite(emails: string[]): Promise<InviteResult[]> {
    const out = await this.checked("Inviting addresses", [
      "run",
      ...this.target,
      "accessRules:invite",
      JSON.stringify({ emails }),
    ]);
    const parsed = JSON.parse(out) as { results?: unknown };
    if (!Array.isArray(parsed.results)) {
      throw new Error("The deployment did not report the invitations.");
    }
    return parsed.results as InviteResult[];
  }

  /** Names only, so no value is read that is not needed. */
  async variableNames(): Promise<Set<string>> {
    const out = await this.checked("Listing variables", [
      "env",
      "list",
      "--names-only",
      ...this.target,
    ]);
    return new Set(out.split(/\r?\n/).filter((line) => /^[A-Z][A-Z0-9_]*$/.test(line)));
  }

  /** The value of a variable that `variableNames` listed. The caller adds secrets to the redactor. */
  async getVariable(name: string): Promise<string> {
    const out = await this.checked(`Reading ${name}`, ["env", "get", name, ...this.target]);
    return out.replace(/\r?\n$/, "");
  }

  /** The value goes through standard input, where other programs on this machine cannot read it. */
  async setVariable(name: string, value: string): Promise<void> {
    await this.checked(`Setting ${name}`, ["env", "set", name, ...this.target], value);
  }

  /** Several in one change on the deployment, so that the server never sees only some of them. */
  async setVariables(values: Record<string, string>): Promise<void> {
    const file = Object.entries(values)
      .map(([name, value]) => `${name}=${quoted(value)}`)
      .join("\n");
    await this.checked(
      `Setting ${Object.keys(values).join(" and ")}`,
      ["env", "set", "--force", ...this.target],
      file,
    );
  }

  async removeVariable(name: string): Promise<void> {
    await this.checked(`Removing ${name}`, ["env", "remove", name, ...this.target]);
  }

  /** Codegen is off: it would rewrite files tracked by git. */
  async deployBackend(): Promise<void> {
    const args =
      this.deployment === "development"
        ? ["dev", "--once", "--codegen", "disable"]
        : ["deploy", "--yes", "--codegen", "disable"];
    await this.checked("Deploying the backend", args);
  }

  /** Builds the web app. Nothing on the deployment changes. */
  async buildWeb(): Promise<void> {
    const build = await this.run(["bun", "run", "build", "--filter=@kaipu/cloud"], {
      cwd: this.root,
    });
    if (build.code !== 0) throw new CommandError("Building the web app", build, this.redactor);
  }

  /** Uploads what `buildWeb` made to the deployment's static hosting. */
  async uploadWeb(): Promise<void> {
    const upload = await this.run(
      [cloudBin(this.root, "static-hosting"), "upload", ...this.target],
      { cwd: cloudDir(this.root) },
    );
    if (upload.code !== 0) throw new CommandError("Uploading the web app", upload, this.redactor);
  }
}
