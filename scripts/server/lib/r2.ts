/**
 * The R2 bucket: `wrangler` for what a Cloudflare login can do, and the server's own storage adapter
 * to prove that the S3 keys work. Wrangler cannot create those keys, so a person pastes them.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createR2Storage } from "../../../packages/infra-storage/src/r2-storage";
import { cloudBin, cloudDir, CommandError } from "./convex";
import type { Redactor } from "./redact";
import type { Runner, RunResult } from "./run";

export interface Bucket {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

export function r2Endpoint(accountId: string, jurisdiction?: string): string {
  const host = jurisdiction ? `${accountId}.${jurisdiction}` : accountId;
  return `https://${host}.r2.cloudflarestorage.com`;
}

export function tokenPage(accountId: string): string {
  return `https://dash.cloudflare.com/${accountId}/r2/api-tokens`;
}

export interface Account {
  id: string;
  name: string;
}

/** The accounts in the table `wrangler whoami` prints. */
export function parseAccounts(output: string): Account[] {
  const rows = output.matchAll(/[│|]\s*([^│|\n]+?)\s*[│|]\s*([0-9a-f]{32})\s*[│|]/g);
  return [...rows].map((row) => ({ name: row[1]!, id: row[2]! }));
}

export class Wrangler {
  private accountId: string | null = null;

  constructor(
    private readonly root: string,
    private readonly run: Runner,
    private readonly redactor: Redactor,
    private readonly jurisdiction?: string,
  ) {}

  private wrangler(args: string[], interactive = false): Promise<RunResult> {
    return this.run([cloudBin(this.root, "wrangler"), ...args], {
      cwd: cloudDir(this.root),
      interactive,
      env: {
        WRANGLER_SEND_METRICS: "false",
        FORCE_COLOR: "0",
        ...(this.accountId ? { CLOUDFLARE_ACCOUNT_ID: this.accountId } : {}),
      },
    });
  }

  private get jurisdictionArgs(): string[] {
    return this.jurisdiction ? ["-J", this.jurisdiction] : [];
  }

  /**
   * The accounts of the signed-in person; empty when nobody is signed in. Wrangler hides the names
   * when its output is captured; `showAccounts` prints them.
   */
  async accounts(): Promise<Account[]> {
    const result = await this.wrangler(["whoami"]);
    return result.code === 0 ? parseAccounts(result.stdout) : [];
  }

  async showAccounts(): Promise<void> {
    await this.wrangler(["whoami"], true);
  }

  async login(): Promise<void> {
    const result = await this.wrangler(["login"], true);
    if (result.code !== 0) throw new CommandError("wrangler login", result, this.redactor);
  }

  useAccount(id: string): void {
    this.accountId = id;
  }

  /** Creates the bucket unless it is there. Returns whether it was created. */
  async ensureBucket(name: string): Promise<boolean> {
    const info = await this.wrangler(["r2", "bucket", "info", name, ...this.jurisdictionArgs]);
    if (info.code === 0) return false;
    if (!/10006|does not exist/i.test(`${info.stderr}${info.stdout}`)) {
      throw new CommandError(`Looking up the bucket ${name}`, info, this.redactor);
    }
    const created = await this.wrangler(["r2", "bucket", "create", name, ...this.jurisdictionArgs]);
    if (created.code !== 0) {
      throw new CommandError(`Creating the bucket ${name}`, created, this.redactor);
    }
    return true;
  }

  /**
   * The bucket's CORS rules as wrangler prints them; empty when it has none. Output that is not
   * understood counts as rules, so that they are never replaced without asking.
   */
  async corsRules(bucket: string): Promise<string> {
    const result = await this.wrangler([
      "r2",
      "bucket",
      "cors",
      "list",
      bucket,
      ...this.jurisdictionArgs,
    ]);
    const output = `${result.stdout}\n${result.stderr}`;
    // Wrangler answers "no configuration" as an error in some versions and as a notice in others.
    if (/no cors configuration|does not exist.*cors|10059/i.test(output)) return "";
    if (result.code !== 0) {
      throw new CommandError("Reading the CORS rules", result, this.redactor);
    }
    return result.stdout.trim();
  }

  /** Replaces the bucket's rules with the one the web app needs. */
  async setCors(bucket: string, origin: string): Promise<void> {
    const directory = await mkdtemp(join(tmpdir(), "kaipu-cors-"));
    try {
      const file = join(directory, "cors.json");
      await writeFile(file, JSON.stringify(corsDocument(origin)));
      const result = await this.wrangler([
        "r2",
        "bucket",
        "cors",
        "set",
        bucket,
        "--file",
        file,
        "--force",
        ...this.jurisdictionArgs,
      ]);
      if (result.code !== 0) {
        throw new CommandError("Setting the CORS rules", result, this.redactor);
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
}

export function corsDocument(origin: string) {
  return {
    rules: [
      {
        allowed: { origins: [origin], methods: ["GET", "HEAD", "PUT"], headers: ["*"] },
        maxAgeSeconds: 3600,
      },
    ],
  };
}

/** What a browser sends with an upload ticket of `r2-storage.ts`, so CORS has to allow it. */
export const UPLOAD_HEADERS = ["content-type", "if-none-match", "x-amz-checksum-sha256"];

/** Whether the listed rules already let `origin` upload and read. */
export function corsAllows(rules: string, origin: string): boolean {
  return rules.split(/\n\s*\n/).some((block) => {
    const list = (field: string) =>
      block
        .match(new RegExp(`${field}:[ \\t]*(.+)`))?.[1]
        ?.split(",")
        .map((item) => item.trim()) ?? [];
    const headers = list("allowed_headers").map((header) => header.toLowerCase());
    return (
      list("allowed_origins").includes(origin) &&
      ["GET", "HEAD", "PUT"].every((method) => list("allowed_methods").includes(method)) &&
      (headers.includes("*") || UPLOAD_HEADERS.every((header) => headers.includes(header)))
    );
  });
}

function reason(error: unknown, redactor: Redactor): string {
  const message = redactor.text(error instanceof Error ? error.message : String(error));
  if (/\b(401|403)\b/.test(message)) {
    return "R2 refused the keys. Check both values, that the token has Object Read & Write, and that it covers this bucket.";
  }
  if (/\b404\b/.test(message)) return "R2 has no such bucket on this account and jurisdiction.";
  return message;
}

/** How long each request of the probe may take. */
const REQUEST_DEADLINE_MS = 30_000;

/**
 * `request`, given up on after `ms`. The server's storage adapter takes no signal, so its request is
 * only left behind, and it ends with the command.
 */
async function within<T>(ms: number, request: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`R2 did not answer within ${ms / 1000} seconds.`));
      controller.abort();
    }, ms);
  });
  try {
    return await Promise.race([request(controller.signal), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Uploads, reads back and deletes a small object with a signed URL. Returns what failed, or null. */
export async function probeBucket(
  bucket: Bucket,
  redactor: Redactor,
  deadlineMs = REQUEST_DEADLINE_MS,
): Promise<string | null> {
  const storage = createR2Storage(bucket);
  const key = `kaipu-probe/${randomBytes(8).toString("hex")}`;
  const body = new TextEncoder().encode("kaipu probe");
  try {
    const ticket = await storage.createUploadTicket(key, {
      contentType: "text/plain",
      contentLength: body.byteLength,
      checksumSha256: createHash("sha256").update(body).digest("base64"),
      expiresInSeconds: 60,
    });
    const put = await within(deadlineMs, (signal) =>
      fetch(ticket.url, { method: "PUT", headers: ticket.headers, body, signal }),
    );
    if (!put.ok) throw new Error(`R2 upload failed: ${put.status} ${put.statusText}`);
    try {
      const found = await within(deadlineMs, () => storage.headObject(key));
      if (found?.sizeBytes !== body.byteLength) {
        throw new Error("R2 did not give back the object that was just uploaded.");
      }
    } finally {
      await within(deadlineMs, () => storage.deleteObject(key));
    }
    return null;
  } catch (error) {
    return reason(error, redactor);
  }
}
