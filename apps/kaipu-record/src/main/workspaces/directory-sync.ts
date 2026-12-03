import type { WorkspaceConnection } from "@shared/types/workspaces";
import type { WireDirectoryEntry, WireEntryBody } from "../cloud/workspace-directory-client";
import { buildEntryBody } from "./directory-entry";

/**
 * The desktop side of the workspace directory (spec: workspace directory, layer 2). It owns the
 * rules about WHEN something is sent; the client owns how.
 *
 * - Only the "Show on my other machines" switch creates an entry (`publish`, PUT). Every other
 *   call is update-only (PATCH), so no machine can re-publish a workspace the user turned off
 *   elsewhere.
 * - Nothing is sent while the flag is off or while signed out, and nothing is queued: a
 *   rename made signed out reaches the account at the next sign-in through `reconcile`.
 * - A PATCH that finds no entry (404) clears the cached `published` flag.
 */

export type DirectoryOutcome = "ok" | "signed-out" | "flag-off" | "unknown" | "failed";

export interface DirectoryApi {
  list(token: string): Promise<WireDirectoryEntry[]>;
  put(token: string, workspaceId: string, body: WireEntryBody): Promise<void>;
  patch(token: string, workspaceId: string, body: WireEntryBody): Promise<"ok" | "gone">;
  delete(token: string, workspaceId: string): Promise<void>;
  deleteSeenOn(token: string, workspaceId: string, installationId: string): Promise<void>;
}

/** What the registry gives this module; `WorkspaceRegistry` satisfies it. */
export interface DirectoryWorkspaces {
  entries(): readonly DirectoryRow[];
  get(id: string): DirectoryRow | undefined;
  connection(id: string): WorkspaceConnection | undefined;
  setPublished(id: string, published: boolean): Promise<boolean>;
}

interface DirectoryRow {
  id: string;
  name: string;
  color: string;
  initials?: string;
  published?: true;
}

export interface DirectorySyncDeps {
  account(): { userId: string; token: string } | null;
  flagOn(): boolean;
  installation: { id: string; label(): string };
  workspaces: DirectoryWorkspaces;
  api: DirectoryApi;
}

export class DirectorySync {
  /** Refreshes and reconciles run one after another, so two never race on one entry. */
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: DirectorySyncDeps) {}

  /** The token to send with, or why nothing may be sent. */
  private gate(): { token: string } | "signed-out" | "flag-off" {
    if (!this.deps.flagOn()) return "flag-off";
    const account = this.deps.account();
    return account ? { token: account.token } : "signed-out";
  }

  private body(row: DirectoryRow): WireEntryBody {
    return buildEntryBody(row, this.deps.workspaces.connection(row.id), {
      installationId: this.deps.installation.id,
      label: this.deps.installation.label(),
    });
  }

  private serial<T>(run: () => Promise<T>): Promise<T> {
    const next = this.tail.then(run, run);
    this.tail = next.catch(() => undefined);
    return next;
  }

  /** The switch turned on: create or replace the entry. The only call that can create one. */
  async publish(id: string): Promise<DirectoryOutcome> {
    const gate = this.gate();
    if (typeof gate === "string") return gate;
    const row = this.deps.workspaces.get(id);
    if (!row) return "unknown";
    return this.serial(async () => {
      try {
        await this.deps.api.put(gate.token, id, this.body(row));
      } catch (error) {
        console.error("[directory] publish failed", error);
        return "failed";
      }
      await this.deps.workspaces.setPublished(id, true);
      return "ok";
    });
  }

  /** The switch turned off: delete the entry. Needs a sign-in; nothing is queued otherwise. */
  async unpublish(id: string): Promise<DirectoryOutcome> {
    const gate = this.gate();
    if (typeof gate === "string") return gate;
    return this.serial(async () => {
      try {
        await this.deps.api.delete(gate.token, id);
      } catch (error) {
        console.error("[directory] unpublish failed", error);
        return "failed";
      }
      await this.deps.workspaces.setPublished(id, false);
      return "ok";
    });
  }

  /** "Also remove it from your other machines?" on delete: the entry goes, wherever it was cached. */
  removeEntry(id: string): Promise<DirectoryOutcome> {
    return this.unpublish(id);
  }

  /** Name, color or connection changed, or the workspace was opened. Update-only; never throws. */
  async refresh(id: string): Promise<void> {
    const row = this.deps.workspaces.get(id);
    if (!row?.published) return;
    const gate = this.gate();
    if (typeof gate === "string") return;
    await this.serial(() => this.patch(gate.token, id));
  }

  private async patch(token: string, id: string): Promise<void> {
    const row = this.deps.workspaces.get(id);
    if (!row?.published) return;
    try {
      const result = await this.deps.api.patch(token, id, this.body(row));
      if (result === "gone") await this.deps.workspaces.setPublished(id, false);
    } catch (error) {
      console.error("[directory] refresh failed", error);
    }
  }

  /**
   * A workspace left this machine's list. The entry stays (it may live elsewhere); only this
   * installation's seen-on line goes. Signed out, the next sign-in's reconcile does it.
   */
  async workspaceRemoved(id: string, wasPublished: boolean): Promise<void> {
    if (!wasPublished) return;
    const gate = this.gate();
    if (typeof gate === "string") return;
    await this.serial(() => this.dropSeenOn(gate.token, id));
  }

  private async dropSeenOn(token: string, id: string): Promise<void> {
    try {
      await this.deps.api.deleteSeenOn(token, id, this.deps.installation.id);
    } catch (error) {
      console.error("[directory] seen-on removal failed", error);
    }
  }

  /** At every sign-in (and when the flag turns on while signed in). */
  async reconcile(): Promise<void> {
    const gate = this.gate();
    if (typeof gate === "string") return;
    await this.serial(async () => {
      for (const row of this.deps.workspaces.entries()) {
        if (row.published) await this.patch(gate.token, row.id);
      }
      let remote: WireDirectoryEntry[];
      try {
        remote = await this.deps.api.list(gate.token);
      } catch (error) {
        console.error("[directory] list failed", error);
        return;
      }
      for (const entry of remote) {
        if (this.deps.workspaces.get(entry.workspaceId)) continue;
        if (entry.seenOn.some((s) => s.installationId === this.deps.installation.id)) {
          await this.dropSeenOn(gate.token, entry.workspaceId);
        }
      }
    });
  }
}
