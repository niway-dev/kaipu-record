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

export class CommandError extends Error {
  constructor(what: string, result: RunResult, redactor: Redactor) {
    const output = `${result.stderr}\n${result.stdout}`.trim();
    super(redactor.text(`${what} failed (exit ${result.code}).${output ? `\n${output}` : ""}`));
    this.name = "CommandError";
  }
}

export class ConvexCli {
  constructor(
    private readonly root: string,
    private readonly run: Runner,
    private readonly redactor: Redactor,
    /** The development deployment instead of the production one. */
    private readonly dev: boolean,
  ) {}

  private get target(): string[] {
    return this.dev ? [] : ["--prod"];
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

  /** Names only, so no value is read that is not needed. */
  async variableNames(): Promise<Set<string>> {
    const out = await this.checked("Listing variables", [
      "env",
      "list",
      "--names-only",
      ...this.target,
    ]);
    return new Set(out.split("\n").filter((line) => /^[A-Z][A-Z0-9_]*$/.test(line)));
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

  /** Codegen is off: it would rewrite files tracked by git. */
  async deployBackend(): Promise<void> {
    const args = this.dev
      ? ["dev", "--once", "--codegen", "disable"]
      : ["deploy", "--yes", "--codegen", "disable"];
    await this.checked("Deploying the backend", args);
  }

  /** Builds the web app and uploads it to the deployment's static hosting. */
  async deployWeb(): Promise<void> {
    const build = await this.run(["bun", "run", "build", "--filter=@kaipu/cloud"], {
      cwd: this.root,
    });
    if (build.code !== 0) throw new CommandError("Building the web app", build, this.redactor);
    const upload = await this.run(
      [cloudBin(this.root, "static-hosting"), "upload", ...this.target],
      { cwd: cloudDir(this.root) },
    );
    if (upload.code !== 0) throw new CommandError("Uploading the web app", upload, this.redactor);
  }
}
