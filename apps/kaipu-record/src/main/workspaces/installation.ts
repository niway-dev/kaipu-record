import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";

/**
 * This installation of Kaipu, for the workspace directory's "seen on" line (spec decision 5): a
 * random id generated once and kept in userData, and a label the user may rename. The default
 * label is the machine model and the OS, never the computer name, which often contains the
 * person's name. Nothing in this file reads the hostname.
 */

const MAX_LABEL = 60;
/** What the directory API accepts as an installation id. */
const ID_FORMAT = /^[A-Za-z0-9_-]{8,64}$/;

/** Where the model comes from; injected so the label is testable on any machine. */
export interface InstallationSource {
  platform: NodeJS.Platform;
  /** `sysctl hw.model` on macOS, e.g. "MacBookPro18,3"; null when unknown. */
  macModel(): string | null;
}

const MAC_FAMILIES: Record<string, string> = {
  MacBookPro: "MacBook Pro",
  MacBookAir: "MacBook Air",
  MacBook: "MacBook",
  Macmini: "Mac mini",
  iMacPro: "iMac Pro",
  iMac: "iMac",
  MacPro: "Mac Pro",
  Mac: "Mac",
};

/** "MacBookPro18,3" gives "MacBook Pro". Anything that is not a Mac model identifier gives "Mac". */
export function macModelFamily(model: string | null): string {
  const match = /^([A-Za-z]+?)\d+,\d+$/.exec(model ?? "");
  return (match && MAC_FAMILIES[match[1]!]) || "Mac";
}

export function defaultInstallationLabel(source: InstallationSource): string {
  if (source.platform === "darwin") return `${macModelFamily(source.macModel())} · macOS`;
  if (source.platform === "win32") return "Windows PC";
  return "Linux PC";
}

/** The real source: one bounded `sysctl` call on macOS; a failure reads as an unknown model. */
export async function systemInstallationSource(): Promise<InstallationSource> {
  const model = await new Promise<string | null>((resolve) => {
    if (process.platform !== "darwin") return resolve(null);
    execFile("sysctl", ["-n", "hw.model"], { timeout: 2_000 }, (error, stdout) => {
      resolve(error ? null : stdout.trim() || null);
    });
  });
  return { platform: process.platform, macModel: () => model };
}

function cleanLabel(value: string): string {
  let kept = "";
  for (const char of value.trim()) {
    if (kept.length + char.length > MAX_LABEL) break;
    kept += char;
  }
  return kept.trim();
}

export class InstallationStore {
  private customLabel: string | null;
  private writes: Promise<unknown> = Promise.resolve();

  private constructor(
    private readonly file: string,
    private readonly source: InstallationSource,
    readonly id: string,
    custom: string | null,
  ) {
    this.customLabel = custom;
  }

  static async open(file: string, source: InstallationSource): Promise<InstallationStore> {
    let id: string | null = null;
    let custom: string | null = null;
    let raw: string | null = null;
    try {
      raw = await readFile(file, "utf-8");
    } catch (error) {
      // Only a missing file mints an id. A file that exists but cannot be read (permissions,
      // I/O) holds an id this machine already published under: throw, never write over it.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    try {
      const parsed = JSON.parse(raw ?? "null") as Record<string, unknown> | null;
      if (parsed === null) throw new Error("no installation file");
      if (typeof parsed["id"] === "string" && ID_FORMAT.test(parsed["id"])) id = parsed["id"];
      if (typeof parsed["label"] === "string" && cleanLabel(parsed["label"])) {
        custom = cleanLabel(parsed["label"]);
      }
    } catch {
      // Missing or invalid content: a new installation id is created below.
    }
    const store = new InstallationStore(file, source, id ?? randomUUID(), custom);
    if (id === null) await store.write();
    return store;
  }

  label(): string {
    return this.customLabel ?? defaultInstallationLabel(this.source);
  }

  /** An empty name goes back to the default label. */
  async setLabel(value: string): Promise<void> {
    const next = cleanLabel(value) || null;
    const run = this.writes.then(() => this.write(next));
    this.writes = run.catch(() => undefined);
    await run;
    this.customLabel = next;
  }

  private async write(label: string | null = this.customLabel): Promise<void> {
    const temp = `${this.file}.${randomUUID()}.tmp`;
    await writeFile(
      temp,
      JSON.stringify({
        id: this.id,
        ...(label ? { label } : {}),
      }),
      "utf-8",
    );
    await rename(temp, this.file);
  }
}
