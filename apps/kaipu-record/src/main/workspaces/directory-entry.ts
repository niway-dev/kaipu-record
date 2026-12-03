import type { WorkspaceConnection } from "@shared/types/workspaces";
import type {
  WireConnection,
  WireEntryBody,
  WireSeenOn,
} from "../cloud/workspace-directory-client";
import { deriveInitials } from "./identity";

/** The provider root a connection's `folder` is relative to (see `connectionOfPath`). */
function rootOf(connection: WorkspaceConnection): string {
  if (connection.labelProvider === "google-drive") return "My Drive";
  if (connection.labelProvider === "icloud") return "iCloud Drive";
  return "";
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
 * The per-machine connection (ADR 0070) as the directory publishes it: provider, account, root
 * and the folder relative to it. No absolute path ever leaves the machine; a folder that is not
 * relative is published as "local" instead of leaking one.
 */
export function toWireConnection(connection: WorkspaceConnection | undefined): WireConnection {
  if (!connection || !isRelative(connection.folder)) return { kind: "local" };
  return {
    kind: "cloud-folder",
    provider:
      connection.labelProvider === "cloud-provider"
        ? connection.provider
        : connection.labelProvider,
    account: connection.account,
    root: rootOf(connection),
    folder: connection.folder,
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
