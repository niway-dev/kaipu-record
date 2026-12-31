import { rename } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";

/** What Windows raises while an antivirus or a just-exited process still holds a file inside. */
const LOCKED_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const DELAYS_MS = [150, 400, 900, 2000, 4000];

/**
 * Renames a freshly written directory, waiting out a short lock on Windows. An aborted `signal`
 * ends the wait and rejects before the next attempt.
 */
export async function renameWhenUnlocked(
  from: string,
  to: string,
  options: {
    platform?: NodeJS.Platform;
    renameImpl?: (from: string, to: string) => Promise<void>;
    delaysMs?: readonly number[];
    signal?: AbortSignal;
  } = {},
): Promise<void> {
  const { signal } = options;
  const renameImpl = options.renameImpl ?? rename;
  const delays =
    (options.platform ?? process.platform) === "win32" ? (options.delaysMs ?? DELAYS_MS) : [];
  signal?.throwIfAborted();
  for (const delay of delays) {
    try {
      return await renameImpl(from, to);
    } catch (error) {
      if (!LOCKED_CODES.has((error as NodeJS.ErrnoException).code ?? "")) throw error;
      await sleep(delay, undefined, { signal });
    }
  }
  await renameImpl(from, to);
}
