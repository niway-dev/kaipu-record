// Rationale and contracts: features/server-profiles.md
import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import { IPC_CHANNELS } from "@shared/types/ipc";
import { serverIdentityStrings } from "@shared/server-context";
import type { ServerCheckResult, ServerListItem } from "@shared/types/servers";
import { normalizeServerAddress } from "./address";
import { fetchServerDiscovery } from "./discovery";
import { countQueuedUploads, type ServerDetails, type ServerProfiles } from "./profiles";

const MAX_NAME_LENGTH = 60;

export interface ServerIpcDeps {
  profiles: ServerProfiles;
  getMainWindow: () => BrowserWindow | null;
  /** Quit through the quit guards and start again. `onCancel` runs if the person keeps the app. */
  relaunch: (onCancel: () => void) => void;
  /** End the session stored in a server's folder, on that server. */
  signOut: (server: { origin: string; directory: string }) => Promise<void>;
  /** Keep these strings out of every analytics event. */
  hideFromAnalytics: (strings: string[]) => void;
}

interface Found {
  origin: string;
  name: string;
  details: ServerDetails;
}

export function registerServerIpc(deps: ServerIpcDeps): { refreshActive: () => Promise<boolean> } {
  const { profiles } = deps;

  async function find(
    address: unknown,
  ): Promise<Found | Extract<ServerCheckResult, { ok: false }>> {
    const check = normalizeServerAddress(address);
    if (!check.ok) return { ok: false, reason: check.reason };
    if (profiles.profile(check.origin)) return { ok: false, reason: "already-added" };
    deps.hideFromAnalytics(serverIdentityStrings({ origin: check.origin, name: "" }));
    const result = await fetchServerDiscovery(check.origin);
    if (!result.ok) {
      if (result.reason !== "redirected") return { ok: false, reason: result.reason };
      const { reason, redirectOrigin } = result;
      deps.hideFromAnalytics(serverIdentityStrings({ origin: redirectOrigin, name: "" }));
      return { ok: false, reason, redirectOrigin };
    }
    // The name is the owner's text: one line, short enough for a row.
    const name = result.discovery.name.replace(/\s+/g, " ").trim().slice(0, MAX_NAME_LENGTH);
    const found: Found = {
      origin: check.origin,
      name: name || new URL(check.origin).host,
      details: {
        webUrl: result.discovery.webUrl,
        cloudUploads: result.discovery.capabilities.cloudUploads,
      },
    };
    deps.hideFromAnalytics(serverIdentityStrings({ ...found, webUrl: found.details.webUrl }));
    return found;
  }

  /**
   * Ask the active server what it offers now; the answer takes effect at the next launch. False
   * only when nothing answered: a server without a discovery document is still there.
   */
  async function refreshActive(): Promise<boolean> {
    const result = await fetchServerDiscovery(profiles.active.origin);
    if (!result.ok) return result.reason !== "no-connection";
    if (profiles.active.kind === "custom") {
      deps.hideFromAnalytics(
        serverIdentityStrings({ ...profiles.active, webUrl: result.discovery.webUrl }),
      );
    }
    profiles.saveDetails(profiles.active.origin, {
      webUrl: result.discovery.webUrl,
      cloudUploads: result.discovery.capabilities.cloudUploads,
    });
    return true;
  }

  function handle<T>(channel: string, run: (input: unknown) => T, refused: Awaited<T>): void {
    ipcMain.handle(channel, (event: IpcMainInvokeEvent, input?: unknown) =>
      event.sender === deps.getMainWindow()?.webContents ? run(input) : refused,
    );
  }

  handle<ServerListItem[]>(
    IPC_CHANNELS.serversList,
    () =>
      profiles.list().map((server) => ({
        origin: server.origin,
        name: server.name,
        kind: server.kind,
        webUrl: server.webUrl,
        active: server.origin === profiles.active.origin,
        queuedUploads: countQueuedUploads(server.directory),
      })),
    [],
  );

  const refusedCheck: ServerCheckResult = { ok: false, reason: "invalid-address" };

  handle<Promise<ServerCheckResult>>(
    IPC_CHANNELS.serversCheck,
    async (address) => {
      const found = await find(address);
      return "ok" in found ? found : { ok: true, origin: found.origin, name: found.name };
    },
    refusedCheck,
  );

  handle<Promise<ServerCheckResult>>(
    IPC_CHANNELS.serversAdd,
    async (address) => {
      const found = await find(address);
      if ("ok" in found) return found;
      profiles.add(found.origin, found.name, found.details);
      return { ok: true, origin: found.origin, name: found.name };
    },
    refusedCheck,
  );

  // A switch to a server that is being signed out and deleted would restart onto nothing.
  const removing = new Set<string>();

  handle<boolean>(
    IPC_CHANNELS.serversSwitch,
    (origin) => {
      const previous = profiles.active.origin;
      if (typeof origin !== "string" || origin === previous) return false;
      if (removing.has(origin) || !profiles.setActive(origin)) return false;
      deps.relaunch(() => void profiles.setActive(previous));
      return true;
    },
    false,
  );

  handle<Promise<boolean>>(
    IPC_CHANNELS.serversRemove,
    async (origin) => {
      if (typeof origin !== "string") return false;
      const server = profiles.profile(origin);
      if (!server || server.kind !== "custom" || profiles.inUse(origin)) return false;
      // Best effort: an unreachable server must not keep its folder on this computer.
      removing.add(origin);
      try {
        await deps.signOut(server).catch(() => undefined);
        return profiles.remove(origin);
      } finally {
        removing.delete(origin);
      }
    },
    false,
  );

  handle<Promise<boolean>>(IPC_CHANNELS.serversReachable, () => refreshActive(), false);

  return { refreshActive };
}
