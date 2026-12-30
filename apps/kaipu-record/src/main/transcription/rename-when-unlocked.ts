import { rename } from "node:fs/promises";

/** What Windows raises while an antivirus or a just-exited process still holds a file inside. */
const LOCKED_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const DELAYS_MS = [150, 400, 900, 2000, 4000];

/** Renames a freshly written directory, waiting out a short lock on Windows. */
export async function renameWhenUnlocked(
  from: string,
  to: string,
  options: {
    platform?: NodeJS.Platform;
    renameImpl?: (from: string, to: string) => Promise<void>;
    delaysMs?: readonly number[];
  } = {},
): Promise<void> {
  const renameImpl = options.renameImpl ?? rename;
  const delays =
    (options.platform ?? process.platform) === "win32" ? (options.delaysMs ?? DELAYS_MS) : [];
  for (const delay of delays) {
    try {
      return await renameImpl(from, to);
    } catch (error) {
      if (!LOCKED_CODES.has((error as NodeJS.ErrnoException).code ?? "")) throw error;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  await renameImpl(from, to);
}
