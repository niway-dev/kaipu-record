// Rationale and contracts: features/server-profiles.md
import { ServerProfiles } from "./profiles";

/**
 * The server list of this computer, with Kaipu Cloud built in from the build's environment. The
 * only place the app reads those addresses: every client takes its address from a profile.
 */
export function openServerProfiles(userData: string): ServerProfiles {
  const cloudUrl = import.meta.env.MAIN_VITE_SERVER_URL;
  if (!cloudUrl) throw new Error("MAIN_VITE_SERVER_URL is not set — check .env");
  return new ServerProfiles({
    userData,
    cloudUrl,
    cloudWebUrl: import.meta.env.MAIN_VITE_WEB_URL,
  });
}
