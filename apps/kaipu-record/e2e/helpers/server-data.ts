import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";

const MAIN_BUNDLE = path.resolve(__dirname, "..", "..", "out", "main", "index.js");

/**
 * The server built into the app under test, read from the build itself (`openServerProfiles`):
 * the test process's environment says nothing about what an earlier build inlined.
 */
export function builtServerUrl(bundle = MAIN_BUNDLE): string {
  const url = /const cloudUrl = "([^"]+)"/.exec(readFileSync(bundle, "utf-8"))?.[1];
  if (!url) throw new Error(`no built-in server address in ${bundle}; build the app first`);
  return url;
}

/** Where the app keeps one server's files, the folder `serverKey` derives (src/main/servers/profiles.ts). */
export function serverDataPath(userDataDir: string, serverUrl = builtServerUrl()): string {
  const origin = new URL(serverUrl).origin;
  const key = createHash("sha256").update(origin).digest("hex").slice(0, 16);
  return path.join(userDataDir, "servers", key);
}

/** The same folder, created, for a test that seeds a session or a queue before launch. */
export async function seedServerData(userDataDir: string, serverUrl?: string): Promise<string> {
  const directory = serverDataPath(userDataDir, serverUrl);
  await mkdir(directory, { recursive: true });
  return directory;
}
