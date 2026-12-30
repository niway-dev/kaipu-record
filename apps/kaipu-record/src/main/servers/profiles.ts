// Rationale and contracts: features/server-profiles.md
import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { KAIPU_CLOUD_NAME, type ServerContext, type ServerKind } from "@shared/server-context";
import { isAllowedWebOrigin, normalizeServerAddress } from "./address";

/** A server a person added. Kaipu Cloud is never one of these. */
export interface StoredServer {
  origin: string;
  name: string;
  addedAt: string;
}

/** What a server last said about itself, kept in its own folder. */
export interface ServerDetails {
  webUrl: string;
  cloudUploads: boolean;
}

export interface ServerProfile extends ServerContext {
  /** Everything that belongs to this server and no other: session, queue, caches, flags. */
  directory: string;
  /** Its web app; null when unknown, and browser sign-in then reports "not configured". */
  webUrl: string | null;
}

interface ServersFile {
  version: 1;
  active: string;
  servers: StoredServer[];
}

export interface ServerProfilesOptions {
  userData: string;
  /** The server built into this build. */
  cloudUrl: string;
  cloudWebUrl?: string | undefined;
  now?: () => Date;
}

/** The first 16 hex characters of the SHA-256 of the origin: the server's folder name. */
export function serverKey(origin: string): string {
  return createHash("sha256").update(origin).digest("hex").slice(0, 16);
}

/**
 * The servers of this computer (`userData/servers.json`). The active one is read once, when this
 * is built, and stays for the run: `setActive` only says which one the next launch gets.
 */
export class ServerProfiles {
  readonly cloudOrigin: string;
  readonly active: ServerProfile;
  private readonly file: string;
  private data: ServersFile;
  /** The saved list could not be read or moved aside: writing now would lose it. */
  private unreadable = false;

  constructor(private readonly options: ServerProfilesOptions) {
    this.cloudOrigin = new URL(options.cloudUrl).origin;
    this.file = join(options.userData, "servers.json");
    this.data = this.read();
    this.active = this.profile(this.data.active) ?? this.profile(this.cloudOrigin)!;
    mkdirSync(this.active.directory, { recursive: true, mode: 0o700 });
  }

  /** Kaipu Cloud first, then the added servers in the order they were added. */
  list(): ServerProfile[] {
    return [this.cloudOrigin, ...this.data.servers.map((server) => server.origin)].map((origin) =>
      this.profile(origin)!,
    );
  }

  profile(origin: string): ServerProfile | null {
    const cloud = origin === this.cloudOrigin;
    const stored = this.data.servers.find((server) => server.origin === origin);
    if (!cloud && !stored) return null;
    const kind: ServerKind = cloud ? "kaipu-cloud" : "custom";
    const directory = join(this.options.userData, "servers", serverKey(origin));
    const details = readDetails(directory, origin);
    return {
      kind,
      origin,
      name: cloud ? KAIPU_CLOUD_NAME : stored!.name,
      directory,
      webUrl: cloud ? originOf(this.options.cloudWebUrl) : (details?.webUrl ?? null),
      cloudUploads: details?.cloudUploads ?? null,
    };
  }

  add(origin: string, name: string, details: ServerDetails): void {
    if (this.profile(origin)) return;
    const addedAt = (this.options.now?.() ?? new Date()).toISOString();
    this.write({ ...this.data, servers: [...this.data.servers, { origin, name, addedAt }] });
    this.saveDetails(origin, details);
  }

  /** Keep what a known server last said; it takes effect at the next launch. */
  saveDetails(origin: string, details: ServerDetails): void {
    const profile = this.profile(origin);
    if (!profile) return;
    mkdirSync(profile.directory, { recursive: true, mode: 0o700 });
    writePrivate(join(profile.directory, "discovery.json"), { version: 1, ...details });
  }

  setActive(origin: string): boolean {
    if (!this.profile(origin)) return false;
    this.write({ ...this.data, active: origin });
    return true;
  }

  /** The server of this run, or the one a pending switch gives the next launch. */
  inUse(origin: string): boolean {
    return origin === this.active.origin || origin === this.data.active;
  }

  /**
   * Delete a server's folder and forget it. Never Kaipu Cloud, never one in use. The folder goes
   * first: a server whose folder stays stays listed, so adding it again cannot bring back the
   * session in it.
   */
  remove(origin: string): boolean {
    if (origin === this.cloudOrigin || this.inUse(origin)) return false;
    const profile = this.profile(origin);
    if (!profile) return false;
    try {
      rmSync(profile.directory, { recursive: true, force: true });
    } catch (error) {
      console.error("servers.remove.failed", error);
      return false;
    }
    const servers = this.data.servers.filter((server) => server.origin !== origin);
    this.write({ ...this.data, servers });
    return true;
  }

  private write(next: ServersFile): void {
    if (this.unreadable) throw new Error("servers.file.unreadable");
    writePrivate(this.file, next);
    this.data = next;
  }

  /**
   * A missing file is Kaipu Cloud. A damaged one is too, and is kept aside. One that cannot be
   * read or moved stays where it is, and nothing is written over it for the rest of the run.
   */
  private read(): ServersFile {
    const empty: ServersFile = { version: 1, active: this.cloudOrigin, servers: [] };
    let text: string;
    try {
      text = readFileSync(this.file, "utf-8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        console.error("servers.file.unreadable", error);
        this.unreadable = true;
      }
      return empty;
    }
    const parsed = parseServersFile(text);
    if (!parsed) return this.keepAside(empty);
    // A later build may have another Kaipu Cloud address: it is never listed twice.
    return { ...parsed, servers: parsed.servers.filter((s) => s.origin !== this.cloudOrigin) };
  }

  private keepAside(fallback: ServersFile): ServersFile {
    console.error("servers.file.damaged");
    try {
      renameSync(
        this.file,
        `${this.file}.damaged-${(this.options.now?.() ?? new Date()).getTime()}`,
      );
    } catch (error) {
      console.error("servers.file.unreadable", error);
      this.unreadable = true;
    }
    return fallback;
  }
}

function parseServersFile(text: string): ServersFile | null {
  try {
    const value = JSON.parse(text) as Partial<ServersFile> | null;
    if (value?.version !== 1 || typeof value.active !== "string") return null;
    if (!Array.isArray(value.servers) || !value.servers.every(isStoredServer)) return null;
    return { version: 1, active: value.active, servers: value.servers };
  } catch {
    return null;
  }
}

/** The origin must be exactly what adding it would have saved: it picks where requests go. */
function isStoredServer(value: unknown): value is StoredServer {
  const server = value as Partial<StoredServer> | null;
  if (typeof server?.name !== "string" || typeof server.addedAt !== "string") return false;
  const check = normalizeServerAddress(server.origin);
  return check.ok && check.origin === server.origin;
}

function readDetails(directory: string, origin: string): ServerDetails | null {
  try {
    const value = JSON.parse(readFileSync(join(directory, "discovery.json"), "utf-8")) as {
      webUrl?: unknown;
      cloudUploads?: unknown;
    };
    const web = normalizeServerAddress(value.webUrl);
    if (!web.ok || !isAllowedWebOrigin(origin, web.origin)) return null;
    if (typeof value.cloudUploads !== "boolean") return null;
    return { webUrl: web.origin, cloudUploads: value.cloudUploads };
  } catch {
    return null;
  }
}

function originOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/** Atomic, and readable only by this user. */
function writePrivate(path: string, value: unknown): void {
  const tmp = `${path}.tmp`;
  rmSync(tmp, { force: true });
  writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}

const WAITING_UPLOADS: ReadonlySet<string> = new Set([
  "queued",
  "preparing",
  "uploading",
  "verifying",
  "paused-offline",
  "paused-auth",
  "interrupted",
]);

/** How many uploads a server's queue still holds, across its accounts. Unreadable files count 0. */
export function countQueuedUploads(directory: string): number {
  const folder = join(directory, "cloud-transfers");
  let names: string[];
  try {
    names = readdirSync(folder).filter((name) => name.endsWith(".json"));
  } catch {
    return 0;
  }
  let count = 0;
  for (const name of names) {
    try {
      const { transfers } = JSON.parse(readFileSync(join(folder, name), "utf-8")) as {
        transfers?: Array<{ direction?: unknown; state?: unknown }>;
      };
      count += (transfers ?? []).filter(
        (t) => t.direction === "upload" && WAITING_UPLOADS.has(String(t.state)),
      ).length;
    } catch {
      // Nothing to warn about from a file the queue itself cannot read.
    }
  }
  return count;
}
