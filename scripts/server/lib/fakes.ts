/** Fake `convex`, `wrangler`, `git`, R2 and server for the tests. No test reaches a real service. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { createContext, type Flags } from "./context";
import type { Terminal } from "./prompts";
import type { RunOptions, RunResult, Runner } from "./run";

export const ACCOUNT_ID = "0123456789abcdef0123456789abcdef";
export const SITE = "https://happy-otter-123.convex.site";
const CLOUD = "https://happy-otter-123.convex.cloud";

export const GOOD_KEY = "fake-access-key-id-0001";
export const GOOD_SECRET = "fake-secret-access-key-0001";

export interface Call {
  command: string[];
  input?: string;
  background?: boolean;
}

const done = (stdout = "", code = 0, stderr = ""): RunResult => ({ code, stdout, stderr });

export class FakeWorld {
  readonly root = mkdtempSync(join(tmpdir(), "kaipu-server-cli-"));
  readonly calls: Call[] = [];
  readonly output: string[] = [];

  variables = new Map<string, string>();
  invites = new Set<string>();
  userEmails = new Set<string>();
  convexLoggedIn = true;
  cloudflareLoggedIn = true;
  accounts = [{ name: "(redacted)", id: ACCOUNT_ID }];
  buckets = new Set<string>();
  cors = new Map<string, string[]>();
  objects = new Map<string, number>();
  deployed = false;
  uploaded = false;
  dirty = false;
  head = "a".repeat(40);
  /** Commits that HEAD contains, besides itself. */
  ancestors = new Set<string>(["a".repeat(40)]);
  git = true;
  env: Record<string, string> = {};
  newline = "\n";
  /** What `cors list` prints for a bucket, instead of its rules. */
  corsText = new Map<string, string>();
  /** Infisical's variables, by `environment/tag`. All of them are in the folder /public. */
  infisical = new Map<string, Record<string, string>>();
  /** Folders that Infisical does not have. */
  missingFolders = new Set<string>();
  github = { secret: new Map<string, string>(), variable: new Map<string, string>() };
  /** A website in front of the server, as `SITE_URL` can name. Down, it answers 503. */
  website: { host: string; up: boolean } | null = null;
  /** A command line containing this fails, as when the person stops the run there. */
  failAt: string | null = null;

  constructor() {
    const bin = join(this.root, "apps/cloud/node_modules/.bin");
    mkdirSync(bin, { recursive: true });
    for (const name of ["convex", "static-hosting", "wrangler"]) writeFileSync(join(bin, name), "");
    this.linkProject();
  }

  private get envFile(): string {
    return join(this.root, "apps/cloud/.env.local");
  }

  linkProject(deployment = "dev:happy-otter-123"): void {
    writeFileSync(
      this.envFile,
      `CONVEX_DEPLOYMENT=${deployment} # team: someone, project: my-kaipu\n`,
    );
  }

  unlinkProject(): void {
    rmSync(this.envFile, { force: true });
  }

  remove(): void {
    rmSync(this.root, { recursive: true, force: true });
  }

  /** Every command that changes something, as one line each. */
  changes(): string[] {
    return this.calls
      .map((call) => call.command.join(" "))
      .filter((line) =>
        /env set|env remove|bucket create|cors set|^convex deploy|convex dev --once|static-hosting upload|^convex init|login$/.test(
          line,
        ),
      );
  }

  readonly run: Runner = async (command, options) => {
    const program = basename(command[0]!);
    const line = [program, ...command.slice(1)].join(" ");
    this.calls.push({
      command: [program, ...command.slice(1)],
      input: options.input,
      background: options.background,
    });
    // A failing tool may repeat what it was given, so the fake does.
    if (this.failAt && line.includes(this.failAt)) {
      return done("", 1, `${line}: stopped ${options.input ?? ""}`);
    }
    if (program === "node") return done("v24.1.0\n");
    if (program === "git") return this.runGit(command);
    if (program === "convex") return this.convex(command.slice(1), options);
    if (program === "wrangler") return this.wrangler(command.slice(1), options);
    if (program === "infisical") return this.runInfisical(line);
    if (program === "gh") return this.gh(command.slice(1), options);
    if (program === "bun") return done();
    if (program === "static-hosting") {
      this.uploaded = true;
      return done();
    }
    return done();
  };

  private runInfisical(line: string): RunResult {
    const flag = (name: string) => line.match(new RegExp(`--${name}=(\\S+)`))?.[1];
    const values = this.infisical.get(`${flag("env")}/${flag("tags")}`) ?? {};
    const path = flag("path")!;
    if (this.missingFolders.has(path)) {
      return done(
        "",
        1,
        `Response Code: 404 Not Found\nMessage: Folder with path '${path}' in environment 'dev' was not found.`,
      );
    }
    if (path !== "/public") return done("[]");
    return done(JSON.stringify(Object.entries(values).map(([key, value]) => ({ key, value }))));
  }

  private gh([store, action, name]: string[], options: RunOptions): RunResult {
    const held = this.github[store as "secret" | "variable"];
    if (action === "list")
      return done(JSON.stringify([...held.keys()].map((key) => ({ name: key }))));
    if (action === "set") held.set(name!, options.input ?? "");
    if (action === "delete") held.delete(name!);
    return done();
  }

  private runGit(command: string[]): RunResult {
    if (!this.git) return done("", 128, "fatal: not a git repository");
    if (command[1] === "rev-parse") return done(`${this.head}\n`);
    if (command[1] === "merge-base") {
      const commit = command[3]!;
      return done("", commit === this.head || this.ancestors.has(commit) ? 0 : 1);
    }
    return done(this.dirty ? " M apps/cloud/convex/http.ts\n" : "");
  }

  private convex(args: string[], options: RunOptions): RunResult {
    const [first, second, name] = args;
    if (first === "login" && second === "status") return done("", this.convexLoggedIn ? 0 : 1);
    if (first === "login") {
      this.convexLoggedIn = true;
      return done();
    }
    if (first === "init") {
      this.linkProject();
      return done();
    }
    if (first === "run") {
      if (args.includes("--inline-query"))
        return done(JSON.stringify({ site: SITE, cloud: CLOUD }));
      if (args.includes("accessRules:hasAnyone")) {
        return done(JSON.stringify(this.invites.size > 0 || this.userEmails.size > 0));
      }
      if (args.includes("accessRules:moveInvitations")) {
        return done(JSON.stringify({ moved: 0 }));
      }
      if (args.includes("accessRules:invite")) {
        const { emails } = JSON.parse(args.at(-1)!) as { emails: string[] };
        const results = emails.map((email) => {
          if (this.userEmails.has(email)) return { email, result: "has_account" };
          if (this.invites.has(email)) return { email, result: "already_invited" };
          this.invites.add(email);
          return { email, result: "invited" };
        });
        return done(JSON.stringify({ results }));
      }
    }
    if (first === "env" && second === "list") {
      return done([...this.variables.keys()].map((key) => `${key}${this.newline}`).join(""));
    }
    if (first === "env" && second === "get") {
      const value = this.variables.get(name!);
      return value === undefined ? done("", 0, `✖ not found`) : done(`${value}\n`);
    }
    if (first === "env" && second === "remove") {
      this.variables.delete(name!);
      return done();
    }
    if (first === "env" && second === "set") {
      if (options.input === undefined) return done("", 1, "no value on standard input");
      if (name === "--force") {
        // Several at once, as `.env` text.
        for (const [, key, , value] of options.input.matchAll(/^(\w+)=(['`])(.*)\2$/gm)) {
          this.variables.set(key!, value!);
        }
        return done();
      }
      this.variables.set(name!, options.input);
      return done();
    }
    if (first === "deploy" || first === "dev") {
      this.deployed = true;
      return done();
    }
    return done("", 1, `unexpected: convex ${args.join(" ")}`);
  }

  private wrangler(args: string[], options: RunOptions): RunResult {
    const line = args.join(" ");
    if (args[0] === "whoami") {
      if (!this.cloudflareLoggedIn) return done("You are not authenticated.\n");
      const rows = this.accounts.map((a) => `│ ${a.name} │ ${a.id} │`).join("\n");
      return done(`│ Account Name │ Account ID │\n${rows}\n`);
    }
    if (args[0] === "login") {
      this.cloudflareLoggedIn = true;
      return done();
    }
    const [, , action] = args;
    if (action === "info") {
      return this.buckets.has(args[3]!)
        ? done("{}")
        : done("", 1, "The specified bucket does not exist. [code: 10006]");
    }
    if (action === "create") {
      this.buckets.add(args[3]!);
      return done();
    }
    if (action === "cors" && args[3] === "list") {
      const text = this.corsText.get(args[4]!);
      if (text !== undefined) return done(text);
      const origins = this.cors.get(args[4]!);
      return origins
        ? done(
            `Listing CORS rules\nallowed_origins:  ${origins.join(", ")}\nallowed_methods:  GET, HEAD, PUT\nallowed_headers:  *\n`,
          )
        : done(`There is no CORS configuration defined for bucket '${args[4]}'.\n`);
    }
    if (action === "cors" && args[3] === "set") {
      const file = JSON.parse(readFileSync(args[args.indexOf("--file") + 1]!, "utf8"));
      this.cors.set(args[4]!, file.rules[0].allowed.origins);
      return done();
    }
    return done("", 1, `unexpected: wrangler ${line} ${options.cwd}`);
  }

  /** R2 (keys checked by their id in the signed request) and the deployed server. */
  readonly fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    if (url.hostname.endsWith(".r2.cloudflarestorage.com")) {
      const credential =
        url.searchParams.get("X-Amz-Credential") ?? request.headers.get("authorization") ?? "";
      if (!credential.includes(GOOD_KEY)) return new Response("", { status: 403 });
      const [, bucket, ...key] = url.pathname.split("/");
      if (!this.buckets.has(bucket!)) return new Response("", { status: 404 });
      const path = key.join("/");
      if (request.method === "PUT") {
        this.objects.set(path, (await request.arrayBuffer()).byteLength);
        return new Response("", { status: 200 });
      }
      if (request.method === "DELETE") {
        this.objects.delete(path);
        return new Response(null, { status: 204 });
      }
      const size = this.objects.get(path);
      return size === undefined
        ? new Response(null, { status: 404 })
        : new Response(null, { headers: { "content-length": String(size) } });
    }
    const website = url.host === this.website?.host ? this.website : null;
    if (website && !website.up) return new Response("", { status: 503 });
    if (!website && !this.deployed) return new Response("", { status: 404 });
    if (url.pathname === "/.well-known/kaipu.json") {
      return Response.json({
        product: "kaipu",
        protocolVersion: 1,
        name: this.variables.get("SERVER_NAME") ?? "Kaipu",
        webUrl: url.origin,
        authMethods: {
          emailPassword: true,
          google: this.variables.has("GOOGLE_CLIENT_ID"),
          passwordReset: false,
        },
        signup: "allowlist",
        capabilities: { cloudUploads: true, workspaceDirectory: true },
      });
    }
    if (url.pathname === "/api/v1/health") return Response.json({ status: "healthy" });
    return website || this.uploaded
      ? new Response("<!doctype html>", { headers: { "content-type": "text/html" } })
      : new Response("", { status: 404 });
  };

  /** A context whose questions are answered by the first pattern that matches. */
  context(flags: Partial<Flags> = {}, answers: Answers = {}, interactive = true) {
    const asked: string[] = [];
    const answer = async (question: string) => {
      asked.push(question);
      const found = Object.entries(answers).find(([pattern]) => question.includes(pattern));
      const value = found?.[1] ?? "";
      if (Array.isArray(value)) return value.length > 1 ? value.shift()! : value[0]!;
      // Guards the tests: a question nobody expected would otherwise repeat forever.
      if (asked.filter((q) => q === question).length > 5) throw new Error(`Stuck on ${question}`);
      return value;
    };
    const terminal: Terminal = { interactive, ask: answer, askHidden: answer };
    const context = createContext(
      {
        root: this.root,
        run: this.run,
        terminal,
        print: (line) => this.output.push(line),
        env: this.env,
        retryDelayMs: 0,
      },
      { dev: false, yes: false, dryRun: false, force: false, ...flags },
    );
    return { context, asked };
  }
}

export type Answers = Record<string, string | string[]>;

export const FIRST_RUN: Answers = {
  "Email addresses": "owner@example.com",
  "Access Key ID": GOOD_KEY,
  "Secret Access Key": GOOD_SECRET,
};
