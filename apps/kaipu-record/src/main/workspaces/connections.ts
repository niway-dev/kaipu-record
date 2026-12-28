import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join, relative, resolve } from "node:path";
import type { WorkspaceConnection } from "@shared/types/workspaces";
import { syncProviderOfPath, syncRootOfPath, withTimeout } from "./synced-folder";

/** Path-only metadata: no directory listing, xattr or file-content read. Safety detection is independent. */
export function connectionOfPath(path: string, home = homedir()): WorkspaceConnection | null {
  const absolute = resolve(path);
  const provider = syncProviderOfPath(absolute, home);
  let root = syncRootOfPath(absolute, home);
  if (!provider || !root) return null;
  let account = root.slice(root.lastIndexOf("/") + 1);
  let labelProvider = "cloud-provider" as WorkspaceConnection["labelProvider"];
  const google = join(home, "Library", "CloudStorage", "GoogleDrive-");
  if (root.startsWith(google)) {
    account = root.slice(google.length);
    const myDrive = join(root, "My Drive");
    if (absolute === myDrive || absolute.startsWith(`${myDrive}/`)) {
      root = myDrive;
      labelProvider = "google-drive";
    }
  } else {
    const iCloud = join(home, "Library", "Mobile Documents", "com~apple~CloudDocs");
    if (absolute === iCloud || absolute.startsWith(`${iCloud}/`)) {
      root = iCloud;
      account = "";
      labelProvider = "icloud";
    }
  }
  return {
    provider,
    account,
    mountKind: root.startsWith(`${join(home, "Library", "CloudStorage")}/`)
      ? "file-provider"
      : provider === "icloud"
        ? "icloud"
        : "legacy",
    folder: relative(root, absolute),
    labelProvider,
    cloudFolderFeatures: false,
  };
}

export function sameConnection(a: WorkspaceConnection, b: WorkspaceConnection): boolean {
  return (
    a.provider === b.provider &&
    a.account === b.account &&
    a.mountKind === b.mountKind &&
    a.folder === b.folder
  );
}

function isStoredConnection(value: unknown): value is WorkspaceConnection {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.provider === "string" &&
    typeof record.account === "string" &&
    typeof record.folder === "string" &&
    typeof record.labelProvider === "string" &&
    typeof record.cloudFolderFeatures === "boolean"
  );
}

/** Reconcile only known entries; old builds preserve this separate preferences key. */
export function reconcileConnections(
  value: unknown,
  entries: readonly { id: string; path: string; resolved?: boolean }[],
  home = homedir(),
): Record<string, WorkspaceConnection> {
  const records = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const result: Record<string, WorkspaceConnection> = {};
  for (const entry of entries) {
    const old = records[entry.id];
    if (entry.resolved === false && isStoredConnection(old)) {
      // An alias whose target did not answer (offline/stalled provider) keeps its saved opt-in.
      result[entry.id] = { ...old };
      continue;
    }
    const detected = connectionOfPath(entry.path, home);
    if (!detected) continue;
    const previous = isStoredConnection(old) ? old : undefined;
    result[entry.id] = {
      ...detected,
      cloudFolderFeatures:
        !!previous && sameConnection(previous, detected) && previous.cloudFolderFeatures === true,
    };
  }
  return result;
}

/** Resolve the home directory once with a bounded timeout. */
export function resolveCanonicalHome(home = homedir()): Promise<string> {
  return withTimeout(realpath(home), 2_000, home);
}

/** Resolve aliases with the same bounded, metadata-only operation as safety detection. */
export async function connectionEntries(
  entries: readonly { id: string; path: string }[],
  home = homedir(),
  canonicalHome?: string,
): Promise<{ id: string; path: string; resolved: boolean }[]> {
  if (entries.length === 0) return [];
  const resolvedHome = canonicalHome ?? (await resolveCanonicalHome(home));
  return Promise.all(
    entries.map(async (entry) => {
      const resolved = await withTimeout<string | null>(realpath(entry.path), 2_000, null);
      if (resolved === null) return { id: entry.id, path: entry.path, resolved: false };
      const path =
        resolved === resolvedHome || resolved.startsWith(`${resolvedHome}/`)
          ? join(home, relative(resolvedHome, resolved))
          : resolved;
      return { id: entry.id, path, resolved: true };
    }),
  );
}
