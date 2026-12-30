// Rationale and contracts: features/server-profiles.md
import { DEFAULT_SERVER_CONTEXT, type ServerContext } from "@shared/server-context";

/**
 * The server this process talks to. Set once at launch, before any window exists; windows get it
 * as a launch argument through `withFlagOverrides`.
 */
let current: ServerContext = DEFAULT_SERVER_CONTEXT;

export function setLaunchServer(server: ServerContext): void {
  const { kind, origin, name, webUrl, cloudUploads } = server;
  current = { kind, origin, name, webUrl, cloudUploads };
}

export function launchServer(): ServerContext {
  return current;
}
