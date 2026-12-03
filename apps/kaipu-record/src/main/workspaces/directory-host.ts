import { ipcMain } from "electron";
import { IPC_CHANNELS } from "@shared/types";
import type { DirectoryChangeResult } from "@shared/types/workspaces";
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
  workspaces: DirectoryWorkspaces & { readonly readOnly: boolean };
  /** Re-list the registry in every window: a switch's cached `published` flag changed. */
  broadcastState(): Promise<void>;
}

export interface DirectoryHost {
  sync: DirectorySync;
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

export async function registerWorkspaceDirectory(deps: DirectoryHostDeps): Promise<DirectoryHost> {
  const installation = await InstallationStore.open(deps.installationFile, deps.installationSource);
  let flag = false;
  const sync = new DirectorySync({
    account: deps.auth.getCurrentAccount,
    flagOn: () => flag,
    installation,
    workspaces: deps.workspaces,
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
      const result = toResult(await sync.publish(id));
      if (result.ok) await deps.broadcastState();
      return result;
    },
  );
  ipcMain.handle(
    IPC_CHANNELS.directoryUnpublish,
    async (_event, id: unknown): Promise<DirectoryChangeResult> => {
      if (typeof id !== "string") return { ok: false, reason: "unknown" };
      const result = toResult(await sync.unpublish(id));
      if (result.ok) await deps.broadcastState();
      return result;
    },
  );
  ipcMain.handle(IPC_CHANNELS.directoryGetLabel, () => installation.label());
  ipcMain.handle(IPC_CHANNELS.directorySetLabel, async (_event, label: unknown) => {
    await installation.setLabel(typeof label === "string" ? label : "");
    // The new label reaches the account with the next refresh or opening; nothing is sent here.
    return installation.label();
  });
  return { sync, setFlag };
}
