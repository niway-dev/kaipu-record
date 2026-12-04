import type { WorkspaceConnection } from "@shared/types/workspaces";
import type {
  DirectoryError,
  WireDirectoryEntry,
  WireEntryBody,
} from "../cloud/workspace-directory-client";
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

function failure(error: unknown): DirectoryOutcome {
  return (error as Partial<DirectoryError> | null)?.kind === "unauthorized"
    ? "signed-out"
    : "failed";
}

export interface DirectoryApi {
  list(token: string): Promise<WireDirectoryEntry[]>;
  put(token: string, workspaceId: string, body: WireEntryBody): Promise<void>;
  patch(token: string, workspaceId: string, body: WireEntryBody): Promise<"ok" | "gone">;
  delete(token: string, workspaceId: string): Promise<void>;
  deleteSeenOn(token: string, workspaceId: string, installationId: string): Promise<void>;
}

/** What the registry gives this module; `WorkspaceRegistry` satisfies it. */
export interface DirectoryWorkspaces {
  /** True when the registry is only a read-only fallback: it cannot know what is registered. */
  readonly readOnly: boolean;
  entries(): readonly DirectoryRow[];
  get(id: string): DirectoryRow | undefined;
  connection(id: string): WorkspaceConnection | undefined;
  /** `userId` is the account that published; the flag is cached per machine, the entry per account. */
  setPublished(id: string, published: boolean, userId: string): Promise<boolean>;
}

interface DirectoryRow {
  id: string;
  name: string;
  color: string;
  initials?: string;
  published?: true;
  publishedBy?: string;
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

  /** The account and token to send with, or why nothing may be sent. Read when a call runs. */
  private gate(): { token: string; userId: string } | "signed-out" | "flag-off" {
    if (!this.deps.flagOn()) return "flag-off";
    const account = this.deps.account();
    return account ? { token: account.token, userId: account.userId } : "signed-out";
  }

  private body(row: DirectoryRow): WireEntryBody {
    return buildEntryBody(row, this.deps.workspaces.connection(row.id), {
      installationId: this.deps.installation.id,
      label: this.deps.installation.label(),
    });
  }

  /**
   * Who is signed in now, captured when a switch action is queued. The action only runs while
   * that same account is signed in: another account's opt-in is never taken from this one.
   */
  private initiator(): string | null {
    return this.deps.account()?.userId ?? null;
  }

  /** The gate for a queued switch action, or the reason it was dropped. */
  private gateFor(initiator: string | null): { token: string; userId: string } | DirectoryOutcome {
    const gate = this.gate();
    if (typeof gate === "string") return gate;
    return gate.userId === initiator ? gate : "signed-out";
  }

  private serial<T>(run: () => Promise<T>): Promise<T> {
    const next = this.tail.then(run, run);
    this.tail = next.catch(() => undefined);
    return next;
  }

  /** The server already changed; a cache failure is logged and must not turn that into a failure. */
  private async cache(id: string, published: boolean, userId: string): Promise<void> {
    try {
      await this.deps.workspaces.setPublished(id, published, userId);
    } catch (error) {
      console.error("[directory] caching the published flag failed", error);
    }
  }

  /** Published by the signed-in account: the only entries this account may touch. */
  private ownRow(id: string, userId: string): DirectoryRow | undefined {
    const row = this.deps.workspaces.get(id);
    return row?.published && row.publishedBy === userId ? row : undefined;
  }

  /**
   * The switch turned on: create or replace the entry. The only call that can create one.
   * The row is read when the call runs, after any earlier call has finished; the account must
   * still be the one that turned the switch.
   */
  publish(id: string): Promise<DirectoryOutcome> {
    if (!this.deps.flagOn()) return Promise.resolve("flag-off");
    const initiator = this.initiator();
    return this.serial(async () => {
      const gate = this.gateFor(initiator);
      if (typeof gate === "string") return gate;
      const row = this.deps.workspaces.get(id);
      if (!row) return "unknown";
      try {
        await this.deps.api.put(gate.token, id, this.body(row));
      } catch (error) {
        console.error("[directory] publish failed", error);
        return failure(error);
      }
      await this.cache(id, true, gate.userId);
      if (!this.deps.workspaces.get(id)) await this.dropSeenOn(gate.token, id);
      return "ok";
    });
  }

  /** The switch turned off: delete the entry. Needs a sign-in; nothing is queued otherwise. */
  unpublish(id: string): Promise<DirectoryOutcome> {
    if (!this.deps.flagOn()) return Promise.resolve("flag-off");
    const initiator = this.initiator();
    return this.serial(async () => {
      const gate = this.gateFor(initiator);
      if (typeof gate === "string") return gate;
      try {
        await this.deps.api.delete(gate.token, id);
      } catch (error) {
        console.error("[directory] unpublish failed", error);
        return failure(error);
      }
      await this.cache(id, false, gate.userId);
      return "ok";
    });
  }

  /** "Also remove it from your other machines?" on delete: the entry goes, wherever it was cached. */
  removeEntry(id: string): Promise<DirectoryOutcome> {
    return this.unpublish(id);
  }

  /** Name, color or connection changed, or the workspace was opened. Update-only; never throws. */
  async refresh(id: string): Promise<void> {
    await this.serial(async () => {
      const gate = this.gate();
      if (typeof gate !== "string") await this.patch(gate, id);
    });
  }

  private async patch(gate: { token: string; userId: string }, id: string): Promise<void> {
    const row = this.ownRow(id, gate.userId);
    if (!row) return;
    try {
      const result = await this.deps.api.patch(gate.token, id, this.body(row));
      if (result === "gone") await this.cache(id, false, gate.userId);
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
    await this.serial(async () => {
      const gate = this.gate();
      if (typeof gate === "string") return;
      await this.dropSeenOn(gate.token, id);
    });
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
    await this.serial(async () => {
      const start = this.gate();
      if (typeof start === "string") return;
      // Read again before every step: a sign-out, a flag-off or another account ends the run.
      const live = () => {
        const gate = this.gate();
        return typeof gate !== "string" && gate.userId === start.userId ? gate : null;
      };
      let remote: WireDirectoryEntry[] | null = null;
      try {
        remote = await this.deps.api.list(start.token);
      } catch (error) {
        console.error("[directory] list failed", error);
      }
      // The server is the authority on what this account published: the cache is one slot per
      // machine, so another account may have overwritten it. Read-only: the registry writes nothing.
      if (remote && !this.deps.workspaces.readOnly) {
        const listed = new Set(remote.map((entry) => entry.workspaceId));
        for (const row of this.deps.workspaces.entries()) {
          const gate = live();
          if (!gate) return;
          if (listed.has(row.id)) await this.cache(row.id, true, gate.userId);
          else if (row.published && row.publishedBy === gate.userId) {
            await this.cache(row.id, false, gate.userId);
          }
        }
      }
      for (const row of this.deps.workspaces.entries()) {
        const gate = live();
        if (!gate) return;
        await this.patch(gate, row.id);
      }
      if (!remote) return;
      // A read-only registry cannot know what is registered here, so it removes nothing.
      if (this.deps.workspaces.readOnly) return;
      for (const entry of remote) {
        if (this.deps.workspaces.get(entry.workspaceId)) continue;
        if (entry.seenOn.some((s) => s.installationId === this.deps.installation.id)) {
          const gate = live();
          if (!gate) return;
          await this.dropSeenOn(gate.token, entry.workspaceId);
        }
      }
    });
  }
}
