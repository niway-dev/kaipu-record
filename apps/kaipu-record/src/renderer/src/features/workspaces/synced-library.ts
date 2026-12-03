import { useFlag } from "@renderer/features/analytics/use-flag";
import type { WorkspaceView } from "@shared/types/workspaces";
import { useOptionalWorkspaces } from "./workspaces-context";

/**
 * The one gate for everything that treats a workspace as a shared library (decision 13, AC7):
 * the `synced-workspaces` flag is on, the workspace has its cloud folder features switched on,
 * and it is a synced folder. With any of the three off the app behaves as it does for a plain
 * folder.
 */
export function isSyncedLibrary(
  workspace: Pick<WorkspaceView, "connection" | "sync"> | null | undefined,
  flagOn: boolean,
): boolean {
  return Boolean(flagOn && workspace?.connection?.cloudFolderFeatures && workspace.sync);
}

/** True while the active workspace is a shared library (see `isSyncedLibrary`). */
export function useSyncedLibrary(): boolean {
  const flagOn = useFlag("synced-workspaces");
  const active = useOptionalWorkspaces()?.active;
  return isSyncedLibrary(active, flagOn);
}
