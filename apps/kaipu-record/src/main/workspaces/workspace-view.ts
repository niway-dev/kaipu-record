import type { SyncProvider, WorkspaceView } from "@shared/types/workspaces";
import { deriveInitials } from "./identity";
import type { Availability, WorkspaceEntry } from "./registry";

/** The drive a macOS path lives on (`/Volumes/<name>/…`), or null for this Mac's own disk. */
export function volumeOf(path: string): string | null {
  const match = /^\/Volumes\/([^/]+)/.exec(path);
  return match ? match[1]! : null;
}

export function toWorkspaceView(
  entry: WorkspaceEntry,
  availability: Availability,
  itemCount: number | null,
  device: string | null = null,
  sync: SyncProvider | null = null,
): WorkspaceView {
  return {
    id: entry.id,
    name: entry.name,
    color: entry.color,
    initials: entry.initials ?? deriveInitials(entry.name),
    path: entry.path,
    volume: volumeOf(entry.path),
    state: availability.state,
    ...(availability.state === "unavailable" ? { reason: availability.reason } : {}),
    itemCount: availability.state === "available" ? itemCount : null,
    device: availability.state === "available" ? device : null,
    sync,
    ...(entry.published && entry.publishedBy
      ? { published: true as const, publishedBy: entry.publishedBy }
      : {}),
  };
}
