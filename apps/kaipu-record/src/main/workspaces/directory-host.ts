import { homedir } from "node:os";
import { ipcMain } from "electron";
import { IPC_CHANNELS } from "@shared/types";
import type { DirectoryChangeResult } from "@shared/types/workspaces";
import { DirectoryOpener, type DirectoryOpenerDeps } from "./directory-open";
import { isDirectory } from "./identity";
import type { AuthHandle } from "../infrastructure/auth-store";
import {
  deleteDirectoryEntry,
  deleteSeenOn,
  listDirectory,
  patchDirectoryEntry,
  putDirectoryEntry,
} from "../cloud/workspace-directory-client";
import {
  DirectorySync,
  type DirectoryApi,
  type DirectoryOutcome,
  type DirectoryWorkspaces,
} from "./directory-sync";
import { InstallationStore, type InstallationSource } from "./installation";

export interface DirectoryHostDeps {
  auth: Pick<AuthHandle, "getCurrentAccount" | "onAccountChanged">;
  serverUrl: string;
  installationFile: string;
  installationSource: InstallationSource;
  workspaces: DirectoryWorkspaces;
  /** Re-list the registry in every window: a switch's cached `published` flag changed. */
  broadcastState(): Promise<void>;
  /** What "Open one of my workspaces…" needs from the registry, the switch and the dialogs. */
  opening: Pick<DirectoryOpenerDeps, "readIdentity" | "register" | "switchTo" | "pickFolder"> &
    Partial<Pick<DirectoryOpenerDeps, "home" | "platform" | "exists">>;
}

export interface DirectoryHost {
  sync: DirectorySync;
  opener: DirectoryOpener;
  /** The renderer resolved the release flag (PostHog lives there); main sends nothing before this. */
  setFlag(on: boolean): void;
}

/** The client functions bound to this build's server. Only this file knows the server URL. */
export function directoryApi(serverUrl: string): DirectoryApi {
  const config = { serverUrl };
  return {
    list: (token) => listDirectory(config, token),
    put: (token, id, body) => putDirectoryEntry(config, token, id, body),
    patch: (token, id, body) => patchDirectoryEntry(config, token, id, body),
    delete: (token, id) => deleteDirectoryEntry(config, token, id),
    deleteSeenOn: (token, id, installationId) => deleteSeenOn(config, token, id, installationId),
  };
}

function toResult(outcome: DirectoryOutcome): DirectoryChangeResult {
  return outcome === "ok" ? { ok: true } : { ok: false, reason: outcome };
}

async function broadcastQuietly(broadcastState: () => Promise<void>, what: string): Promise<void> {
  try {
    await broadcastState();
  } catch (error) {
    console.error(`[directory] broadcasting ${what} failed`, error);
  }
}

/**
 * Reconcile and refresh can change a cached `published` flag with no switch involved (an entry
 * gone, a cache rebuilt from the account's list). Settings learns of registry changes through
 * `broadcastState`, so any real change to the flag is broadcast.
 */
function broadcasting(
  inner: DirectoryWorkspaces,
  broadcastState: () => Promise<void>,
): DirectoryWorkspaces {
  return {
    get readOnly() {
      return inner.readOnly;
    },
    entries: () => inner.entries(),
    get: (id) => inner.get(id),
    connection: (id) => inner.connection(id),
    setPublished: async (id, published, userId) => {
      const before = inner.get(id);
      const wasPublished = before?.published === true;
      const wasBy = before?.publishedBy;
      const result = await inner.setPublished(id, published, userId);
      const after = inner.get(id);
      if (after && ((after.published === true) !== wasPublished || after.publishedBy !== wasBy)) {
        await broadcastQuietly(broadcastState, "the published flag");
      }
      return result;
    },
  };
}

export async function registerWorkspaceDirectory(deps: DirectoryHostDeps): Promise<DirectoryHost> {
  const installation = await InstallationStore.open(deps.installationFile, deps.installationSource);
  let flag = false;
  const sync = new DirectorySync({
    account: deps.auth.getCurrentAccount,
    flagOn: () => flag,
    installation,
    workspaces: broadcasting(deps.workspaces, deps.broadcastState),
    api: directoryApi(deps.serverUrl),
  });
  // At every sign-in. Signing out needs nothing: every call checks the account itself.
  deps.auth.onAccountChanged((userId) => {
    if (userId) void sync.reconcile();
  });
  const setFlag = (on: boolean): void => {
    const turnedOn = on && !flag;
    flag = on;
    if (turnedOn) void sync.reconcile();
  };
  ipcMain.handle(IPC_CHANNELS.directorySetFlag, (_event, on: unknown) => setFlag(on === true));
  ipcMain.handle(
    IPC_CHANNELS.directoryPublish,
    async (_event, id: unknown): Promise<DirectoryChangeResult> => {
      if (typeof id !== "string") return { ok: false, reason: "unknown" };
      if (deps.workspaces.readOnly) return { ok: false, reason: "read-only" };
      return toResult(await sync.publish(id));
    },
  );
  ipcMain.handle(
    IPC_CHANNELS.directoryUnpublish,
    async (_event, id: unknown): Promise<DirectoryChangeResult> => {
      if (typeof id !== "string") return { ok: false, reason: "unknown" };
      return toResult(await sync.unpublish(id));
    },
  );
  const opener = new DirectoryOpener({
    account: deps.auth.getCurrentAccount,
    flagOn: () => flag,
    api: directoryApi(deps.serverUrl),
    removeEntry: (id) => sync.removeEntry(id),
    home: homedir(),
    platform: process.platform,
    exists: isDirectory,
    isRegistered: (id) => deps.workspaces.get(id) !== undefined,
    readOnly: () => deps.workspaces.readOnly,
    setPublished: (id, userId) => deps.workspaces.setPublished(id, true, userId),
    ...deps.opening,
  });
  ipcMain.handle(IPC_CHANNELS.directoryListForOpening, () => opener.listForOpening());
  ipcMain.handle(IPC_CHANNELS.directoryOpen, async (_event, id: unknown) => {
    if (typeof id !== "string") return { ok: false, reason: "unknown" };
    const result = await opener.openFromDirectory(id);
    // A refused open may still have registered the folder (a slow drive, a refused switch).
    void broadcastQuietly(deps.broadcastState, "after an open");
    return result;
  });
  ipcMain.handle(IPC_CHANNELS.directoryRemoveFromAccount, async (_event, id: unknown) => {
    if (typeof id !== "string") return { ok: false, reason: "failed" };
    const result = await opener.removeFromAccount(id);
    // The queue may have cleared this machine's cached `published` flag; do not block the IPC
    // reply on a state broadcast that may wait on a stalled provider.
    if (result.ok) void broadcastQuietly(deps.broadcastState, "after a removal");
    return result;
  });
  ipcMain.handle(IPC_CHANNELS.directoryGetLabel, () => installation.label());
  ipcMain.handle(IPC_CHANNELS.directorySetLabel, async (_event, label: unknown) => {
    await installation.setLabel(typeof label === "string" ? label : "");
    // The new label reaches the account with the next refresh or opening; nothing is sent here.
    return installation.label();
  });
  return { sync, opener, setFlag };
}
