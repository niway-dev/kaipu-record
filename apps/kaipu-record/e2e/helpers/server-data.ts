import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";

/** The server a local build points at, unless the run says otherwise. */
export const BUILT_SERVER_URL = process.env["MAIN_VITE_SERVER_URL"] ?? "http://localhost:3000";

/** Where the app keeps one server's files, the folder `serverKey` derives (src/main/servers/profiles.ts). */
export function serverDataPath(userDataDir: string, serverUrl = BUILT_SERVER_URL): string {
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
