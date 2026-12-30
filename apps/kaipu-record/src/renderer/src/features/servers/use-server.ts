// Rationale and contracts: features/server-profiles.md
import {
  DEFAULT_SERVER_CONTEXT,
  resolveServerUploads,
  type ServerContext,
} from "@shared/server-context";
import { useFlag } from "@renderer/features/analytics/use-flag";

/** The server this run of the app talks to. Fixed until the app restarts. */
export function serverContext(): ServerContext {
  return window.electronAPI?.server ?? DEFAULT_SERVER_CONTEXT;
}

/** Whether cloud uploads are offered here: the same rule the main process applies. */
export function useCloudUploads(): boolean {
  const flag = useFlag("cloud-uploads");
  return resolveServerUploads(serverContext(), flag);
}
