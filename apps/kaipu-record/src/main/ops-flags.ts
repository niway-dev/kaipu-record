import { readFile } from "node:fs/promises";
import { parseOpsFlags, type OpsFlags } from "@shared/ops-flags";
import { atomicWriteFile } from "./library/atomic-write";

/** How long the launch waits for the API before it uses the last saved answer. */
const LAUNCH_WAIT_MS = 1_500;
const REQUEST_TIMEOUT_MS = 10_000;

/** The signed-in account at launch: "Manage people" in the panel decides per person. */
type Account = { userId: string; token: string };

let launchFlags: OpsFlags = {};

/** What ops decided for this process: set once, before any window, and never changed after. */
export function launchOpsFlags(): OpsFlags {
  return launchFlags;
}

export function setLaunchOpsFlags(flags: OpsFlags): void {
  launchFlags = flags;
}

/** The current decisions, or null when ops could not be read. Rejects when the API did not answer. */
async function fetchOpsFlags(serverUrl: string, account: Account | null): Promise<OpsFlags | null> {
  const res = await fetch(`${serverUrl.replace(/\/$/, "")}/api/v1/flags`, {
    headers: account ? { Authorization: `Bearer ${account.token}` } : {},
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`flags failed: ${res.status}`);
  const body = (await res.json()) as { data?: { available?: unknown; flags?: unknown } } | null;
  const flags = body?.data?.available === true ? body.data.flags : null;
  return typeof flags === "object" && flags !== null ? parseOpsFlags(flags) : null;
}

/**
 * The last saved answer. One saved signed out, or by the version that saved the bare flags, holds
 * only decisions for everyone. One saved for another account may hold an "on" meant for that person
 * alone, so only its "off" decisions count: ops turns a flag off for everyone or not at all.
 */
async function readSaved(file: string, userId: string | null): Promise<OpsFlags> {
  try {
    const saved = JSON.parse(await readFile(file, "utf8")) as { userId?: unknown; flags?: unknown };
    const flags = parseOpsFlags("flags" in saved ? saved.flags : saved);
    const savedFor = saved.userId ?? null;
    if (savedFor === null || savedFor === userId) return flags;
    return Object.fromEntries(Object.entries(flags).filter(([, decision]) => decision === "off"));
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
  account: Account | null;
  waitMs?: number;
}): Promise<OpsFlags> {
  const userId = options.account?.userId ?? null;
  const fresh = fetchOpsFlags(options.serverUrl, options.account).catch((error: unknown) => {
    console.warn("[flags] ops flags not refreshed:", error instanceof Error ? error.message : "");
    return null;
  });
  void fresh
    .then((flags) =>
      flags ? atomicWriteFile(options.file, JSON.stringify({ userId, flags })) : undefined,
    )
    .catch((error: unknown) => console.error("[flags] ops flags not saved", error));

  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), options.waitMs ?? LAUNCH_WAIT_MS);
  });
  const saved = await readSaved(options.file, userId);
  const answer = await Promise.race([fresh, late]);
  clearTimeout(timer);
  return answer ?? saved;
}
