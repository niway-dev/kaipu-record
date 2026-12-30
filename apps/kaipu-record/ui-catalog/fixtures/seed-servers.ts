import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { serverDataPath } from "../../e2e/helpers/server-data";

/** Two servers that never answer: `.invalid` does not resolve. */
export const STUDIO_ORIGIN = "https://studio.kaipu.invalid";
export const ARCHIVE_ORIGIN = "https://archive.kaipu.invalid";

/**
 * Add two servers to the profile's `servers.json` (features/server-profiles): “Studio”, with two
 * uploads waiting in its queue, and “Archive”, with none. `custom-active` launches on Studio;
 * otherwise Kaipu Cloud stays the active one.
 */
export async function seedServers(
  userDataDir: string,
  mode: "saved" | "custom-active",
): Promise<void> {
  const addedAt = "2026-01-01T00:00:00.000Z";
  await writeFile(
    path.join(userDataDir, "servers.json"),
    JSON.stringify({
      version: 1,
      active: mode === "custom-active" ? STUDIO_ORIGIN : "",
      servers: [
        { origin: STUDIO_ORIGIN, name: "Studio", addedAt },
        { origin: ARCHIVE_ORIGIN, name: "Archive", addedAt },
      ],
    }),
    { mode: 0o600 },
  );
  const queue = path.join(serverDataPath(userDataDir, STUDIO_ORIGIN), "cloud-transfers");
  await mkdir(queue, { recursive: true });
  await writeFile(
    path.join(queue, "ui-catalog-account.json"),
    JSON.stringify({
      version: 1,
      transfers: [
        { direction: "upload", state: "queued" },
        { direction: "upload", state: "paused-offline" },
      ],
    }),
  );
}
