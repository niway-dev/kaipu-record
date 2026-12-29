import { readFile } from "node:fs/promises";
import { parseOpsFlags, type OpsFlags } from "@shared/ops-flags";
import { atomicWriteFile } from "./library/atomic-write";

/** How long the launch waits for the API before it uses the last saved answer. */
const LAUNCH_WAIT_MS = 1_500;
const REQUEST_TIMEOUT_MS = 10_000;

let launchFlags: OpsFlags = {};

/** What ops decided for this process: set once, before any window, and never changed after. */
export function launchOpsFlags(): OpsFlags {
  return launchFlags;
}

export function setLaunchOpsFlags(flags: OpsFlags): void {
  launchFlags = flags;
}

/** The current decisions, or null when ops could not be read. Rejects when the API did not answer. */
async function fetchOpsFlags(serverUrl: string): Promise<OpsFlags | null> {
  const res = await fetch(`${serverUrl.replace(/\/$/, "")}/api/v1/flags`, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`flags failed: ${res.status}`);
  const body = (await res.json()) as { data?: { available?: unknown; flags?: unknown } } | null;
  const flags = body?.data?.available === true ? body.data.flags : null;
  return typeof flags === "object" && flags !== null ? parseOpsFlags(flags) : null;
}

async function readSaved(file: string): Promise<OpsFlags> {
  try {
    return parseOpsFlags(JSON.parse(await readFile(file, "utf8")));
  } catch {
    return {};
  }
}

/**
 * The decisions this launch runs with: the API's answer when it arrives in time, else the last
 * saved one. An answer that arrives late is only saved, for the next launch. Never rejects.
 */
export async function loadOpsFlags(options: {
  serverUrl: string;
  file: string;
  waitMs?: number;
}): Promise<OpsFlags> {
  const fresh = fetchOpsFlags(options.serverUrl).catch((error: unknown) => {
    console.warn("[flags] ops flags not refreshed:", error instanceof Error ? error.message : "");
    return null;
  });
  void fresh
    .then((flags) => (flags ? atomicWriteFile(options.file, JSON.stringify(flags)) : undefined))
    .catch((error: unknown) => console.error("[flags] ops flags not saved", error));

  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), options.waitMs ?? LAUNCH_WAIT_MS);
  });
  const saved = await readSaved(options.file);
  const answer = await Promise.race([fresh, late]);
  clearTimeout(timer);
  return answer ?? saved;
}
