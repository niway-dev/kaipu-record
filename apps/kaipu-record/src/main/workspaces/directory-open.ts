import type {
  DirectoryOpenList,
  DirectoryOpenResult,
  DirectoryOpenRow,
} from "@shared/types/workspaces";
import type { WireDirectoryEntry } from "../cloud/workspace-directory-client";
import { reachabilityOf, type ReachabilityEnv } from "./directory-reachability";
import type { IdentityRead } from "./identity";

export interface DirectoryOpenerDeps extends ReachabilityEnv {
  account(): { userId: string; token: string } | null;
  flagOn(): boolean;
  api: {
    list(token: string): Promise<WireDirectoryEntry[]>;
    delete(token: string, workspaceId: string): Promise<void>;
  };
  isRegistered(workspaceId: string): boolean;
  readOnly(): boolean;
  /** The synced-folder safety read: bounded, so an evicted identity.json answers "timeout". */
  readIdentity(folder: string): Promise<IdentityRead | "timeout">;
  /** Adds the folder to the registry with its connection. Writes nothing into the folder. */
  register(folder: string): Promise<{ ok: true; id: string } | { ok: false }>;
  /** The normal switch transaction (ADR 0032). */
  switchTo(workspaceId: string): Promise<{ ok: boolean }>;
  /** The native folder picker; null when cancelled. */
  pickFolder(): Promise<string | null>;
}

/**
 * "Open one of my workspaces…" (ADR 0072). Opening means "the folder whose identity.json carries
 * this entry's id", or a refusal: it never creates a folder, never writes identity.json and
 * never mints, rewrites or links an id. Remote entries are only ever returned to the dialog.
 */
export class DirectoryOpener {
  constructor(private readonly deps: DirectoryOpenerDeps) {}

  private gate(): { token: string } | "signed-out" | "flag-off" {
    if (!this.deps.flagOn()) return "flag-off";
    const account = this.deps.account();
    return account ? { token: account.token } : "signed-out";
  }

  private async rowOf(entry: WireDirectoryEntry): Promise<DirectoryOpenRow & { path?: string }> {
    const reach = await reachabilityOf(entry.connection, this.deps);
    const seen = [...entry.seenOn].sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
    return {
      workspaceId: entry.workspaceId,
      name: entry.name,
      color: entry.color,
      initials: entry.initials,
      connection:
        entry.connection.kind === "local"
          ? { kind: "local" }
          : {
              kind: "cloud-folder",
              provider: entry.connection.provider,
              account: entry.connection.account,
              folder: entry.connection.folder,
            },
      seenOn: seen.map((machine) => machine.label),
      alreadyHere: this.deps.isRegistered(entry.workspaceId),
      verdict: reach.verdict,
      ...(reach.platform ? { platform: reach.platform } : {}),
      ...(reach.path ? { path: reach.path } : {}),
    };
  }

  async listForOpening(): Promise<DirectoryOpenList> {
    const gate = this.gate();
    if (typeof gate === "string") return { ok: false, reason: gate };
    try {
      const entries = await this.deps.api.list(gate.token);
      const rows = await Promise.all(entries.map((entry) => this.rowOf(entry)));
      // The resolved path stays in main; the renderer never gets one.
      return { ok: true, rows: rows.map(({ path: _path, ...row }) => row) };
    } catch {
      return { ok: false, reason: "failed" };
    }
  }

  /** `chosenFolder` is for tests and callers that already asked; the IPC never passes one. */
  async openFromDirectory(
    workspaceId: string,
    chosenFolder?: string,
  ): Promise<DirectoryOpenResult> {
    const gate = this.gate();
    if (typeof gate === "string") return { ok: false, reason: gate };
    if (this.deps.readOnly()) return { ok: false, reason: "read-only" };
    let entry: WireDirectoryEntry | undefined;
    try {
      entry = (await this.deps.api.list(gate.token)).find((e) => e.workspaceId === workspaceId);
    } catch {
      return { ok: false, reason: "failed" };
    }
    if (!entry) return { ok: false, reason: "unknown" };
    if (this.deps.isRegistered(workspaceId)) return this.switch(workspaceId);

    const row = await this.rowOf(entry);
    let folder: string;
    if (row.verdict === "open" && row.path) {
      folder = row.path;
    } else if (row.verdict === "choose-copy") {
      const picked = chosenFolder ?? (await this.deps.pickFolder());
      if (!picked) return { ok: false, reason: "cancelled" };
      folder = picked;
    } else {
      return { ok: false, reason: "not-openable" };
    }

    const identity = await this.deps.readIdentity(folder);
    if (identity === "timeout") return { ok: false, reason: "waiting" };
    if (identity.kind === "unreadable") return { ok: false, reason: "unreadable" };
    if (identity.kind === "absent") return { ok: false, reason: "not-a-workspace" };
    if (identity.identity.id !== workspaceId) return { ok: false, reason: "different" };

    const registered = await this.deps.register(folder).catch(() => ({ ok: false as const }));
    if (!registered.ok || registered.id !== workspaceId) return { ok: false, reason: "failed" };
    return this.switch(workspaceId);
  }

  private async switch(workspaceId: string): Promise<DirectoryOpenResult> {
    const result = await this.deps.switchTo(workspaceId).catch(() => ({ ok: false }));
    return result.ok ? { ok: true } : { ok: false, reason: "switch-refused" };
  }

  async removeFromAccount(
    workspaceId: string,
  ): Promise<{ ok: true } | { ok: false; reason: "signed-out" | "flag-off" | "failed" }> {
    const gate = this.gate();
    if (typeof gate === "string") return { ok: false, reason: gate };
    try {
      await this.deps.api.delete(gate.token, workspaceId);
      return { ok: true };
    } catch {
      return { ok: false, reason: "failed" };
    }
  }
}
