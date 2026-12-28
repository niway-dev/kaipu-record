import type { WorkspaceConnection } from "@shared/types/workspaces";
import type {
  WireConnection,
  WireEntryBody,
  WireSeenOn,
} from "../cloud/workspace-directory-client";
import { deriveInitials } from "./identity";

const SHARED_DRIVES = "Shared drives";

/** The provider root and relative folder to publish (see `connectionOfPath`). */
function rootAndFolderOf(connection: WorkspaceConnection): { root: string; folder: string } {
  if (connection.labelProvider === "google-drive") {
    return { root: "My Drive", folder: connection.folder };
  }
  if (connection.labelProvider === "icloud") {
    return { root: "iCloud Drive", folder: connection.folder };
  }
  if (
    connection.provider === "google-drive" &&
    connection.folder.startsWith(`${SHARED_DRIVES}/`) &&
    connection.folder.length > SHARED_DRIVES.length + 1
  ) {
    return {
      root: SHARED_DRIVES,
      folder: connection.folder.slice(SHARED_DRIVES.length + 1),
    };
  }
  return { root: "", folder: connection.folder };
}

function isRelative(folder: string): boolean {
  return (
    !/^[/\\~]/.test(folder) &&
    !/^[A-Za-z]:/.test(folder) &&
    !folder.includes("\\") &&
    !folder.split("/").includes("..")
  );
}

/**
 * The per-machine connection (features/synced-workspaces) as the directory publishes it: provider, account, root
 * and the folder relative to it. No absolute path ever leaves the machine; a folder that is not
 * relative is published as "local" instead of leaking one.
 */
export function toWireConnection(connection: WorkspaceConnection | undefined): WireConnection {
  if (!connection || !isRelative(connection.folder)) return { kind: "local" };
  const { root, folder } = rootAndFolderOf(connection);
  return {
    kind: "cloud-folder",
    provider:
      connection.labelProvider === "cloud-provider"
        ? connection.provider
        : connection.labelProvider,
    account: connection.account,
    root,
    folder,
  };
}

export function buildEntryBody(
  entry: { name: string; color: string; initials?: string },
  connection: WorkspaceConnection | undefined,
  seenOn: WireSeenOn,
): WireEntryBody {
  return {
    name: entry.name,
    color: entry.color,
    initials: entry.initials ?? deriveInitials(entry.name),
    connection: toWireConnection(connection),
    seenOn,
  };
}
