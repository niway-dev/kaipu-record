import type {
  DirectoryOpenList,
  DirectoryOpenResult,
  DirectoryOpenRow,
} from "@shared/types/workspaces";
import type { WireDirectoryEntry } from "../cloud/workspace-directory-client";
import type { DirectoryOutcome } from "./directory-sync";
import { reachabilityOf, type ReachabilityEnv } from "./directory-reachability";
import type { IdentityRead } from "./identity";
import { boundedProbe, SYNCED_PROBE_TIMEOUT_MS } from "./sync-state";

export interface DirectoryOpenerDeps extends ReachabilityEnv {
  account(): { userId: string; token: string } | null;
  flagOn(): boolean;
  api: {
    list(token: string): Promise<WireDirectoryEntry[]>;
  };
  /** Deletes the entry through the sync's serial queue, which also clears the cached flag. */
  removeEntry(workspaceId: string): Promise<DirectoryOutcome>;
  isRegistered(workspaceId: string): boolean;
  readOnly(): boolean;
  /** The synced-folder safety read: bounded, so an evicted identity.json answers "timeout". */
  readIdentity(folder: string): Promise<IdentityRead | "timeout">;
  /**
   * Adds the folder to the registry with its connection. Writes nothing into the folder, and
   * refuses a folder whose identity is not `workspaceId` or whose id is already registered.
   */
  register(folder: string, workspaceId: string): Promise<{ ok: true; id: string } | { ok: false }>;
  /** How long `register` may take before the open answers "waiting". Defaults to the synced-folder bound. */
  registerMs?: number;
  /**
   * Caches that the signed-in user's directory holds this workspace, so the update-only refresh
   * after the switch adds this installation's seenOn line.
   */
  setPublished(workspaceId: string, userId: string): Promise<boolean>;
  /** The normal switch transaction (ADR 0032). */
  switchTo(workspaceId: string): Promise<{ ok: boolean }>;
  /** The native folder picker; null when cancelled. */
  pickFolder(): Promise<string | null>;
}

type OpenRow = DirectoryOpenRow & { path?: string };

const isText = (value: unknown): value is string => typeof value === "string";

/** One entry off the network, checked field by field: null when its shape is not usable. */
function wellFormed(raw: Record<string, unknown>): WireDirectoryEntry | null {
  const c = raw["connection"] as Record<string, unknown> | null | undefined;
  const connectionOk =
    !!c &&
    typeof c === "object" &&
    (c["kind"] === "local" ||
      (c["kind"] === "cloud-folder" &&
        isText(c["provider"]) &&
        isText(c["account"]) &&
        isText(c["root"]) &&
        isText(c["folder"])));
  if (!isText(raw["name"]) || !isText(raw["color"]) || !isText(raw["initials"]) || !connectionOk) {
    return null;
  }
  const seenOn = Array.isArray(raw["seenOn"]) ? raw["seenOn"] : [];
  return {
    ...(raw as unknown as WireDirectoryEntry),
    seenOn: seenOn.filter(
      (s): s is WireDirectoryEntry["seenOn"][number] =>
        !!s &&
        typeof s === "object" &&
        isText((s as Record<string, unknown>)["label"]) &&
        isText((s as Record<string, unknown>)["lastSeenAt"]),
    ),
  };
}

/** The row for an entry whose shape cannot be trusted: it can only be removed. */
function invalidRow(workspaceId: string, raw: Record<string, unknown>): DirectoryOpenRow {
  return {
    workspaceId,
    name: isText(raw["name"]) ? raw["name"] : "",
    color: isText(raw["color"]) ? raw["color"] : "",
    initials: isText(raw["initials"]) ? raw["initials"] : "",
    connection: { kind: "local" },
    seenOn: [],
    alreadyHere: false,
    verdict: "invalid",
  };
}

/**
 * "Open one of my workspaces…" (features/workspace-directory). Opening means "the folder whose identity.json carries
 * this entry's id", or a refusal: it never creates a folder, never writes identity.json and
 * never mints, rewrites or links an id. Remote entries are only ever returned to the dialog.
 */
export class DirectoryOpener {
  /** Workspace ids being opened right now: a second open of the same id is refused. */
  private readonly opening = new Set<string>();

  constructor(private readonly deps: DirectoryOpenerDeps) {}

  private gate(): { token: string; userId: string } | "signed-out" | "flag-off" {
    if (!this.deps.flagOn()) return "flag-off";
    const account = this.deps.account();
    return account ? { token: account.token, userId: account.userId } : "signed-out";
  }

  private stillSignedInAs(userId: string): DirectoryOpenResult | null {
    return this.deps.account()?.userId === userId ? null : { ok: false, reason: "signed-out" };
  }

  private async rowOf(entry: WireDirectoryEntry): Promise<OpenRow> {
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

  /** Every usable raw entry with its id; one without a string id is dropped. */
  private static identified(entries: unknown): { id: string; raw: Record<string, unknown> }[] {
    if (!Array.isArray(entries)) throw new Error("directory list is not a list");
    const out: { id: string; raw: Record<string, unknown> }[] = [];
    for (const raw of entries as unknown[]) {
      if (!raw || typeof raw !== "object") continue;
      const id = (raw as Record<string, unknown>)["workspaceId"];
      if (isText(id) && id !== "") out.push({ id, raw: raw as Record<string, unknown> });
    }
    return out;
  }

  async listForOpening(): Promise<DirectoryOpenList> {
    const gate = this.gate();
    if (typeof gate === "string") return { ok: false, reason: gate };
    try {
      const entries = DirectoryOpener.identified(await this.deps.api.list(gate.token));
      const rows = await Promise.all(
        entries.map(async ({ id, raw }) => {
          const entry = wellFormed(raw);
          if (!entry) return invalidRow(id, raw);
          try {
            return await this.rowOf(entry);
          } catch {
            return invalidRow(id, raw);
          }
        }),
      );
      // The resolved path stays in main; the renderer never gets one.
      return { ok: true, rows: rows.map(({ path: _path, ...row }: OpenRow) => row) };
    } catch {
      return { ok: false, reason: "failed" };
    }
  }

  /**
   * `chosenFolder` is for tests and callers that already asked; the IPC never passes one. One
   * open per id at a time: a second call while one runs answers `busy`.
   */
  async openFromDirectory(
    workspaceId: string,
    chosenFolder?: string,
  ): Promise<DirectoryOpenResult> {
    if (this.opening.has(workspaceId)) return { ok: false, reason: "busy" };
    this.opening.add(workspaceId);
    try {
      return await this.openOnce(workspaceId, chosenFolder);
    } finally {
      this.opening.delete(workspaceId);
    }
  }

  private async openOnce(workspaceId: string, chosenFolder?: string): Promise<DirectoryOpenResult> {
    const gate = this.gate();
    if (typeof gate === "string") return { ok: false, reason: gate };
    if (this.deps.readOnly()) return { ok: false, reason: "read-only" };
    let found: { id: string; raw: Record<string, unknown> } | undefined;
    try {
      found = DirectoryOpener.identified(await this.deps.api.list(gate.token)).find(
        (e) => e.id === workspaceId,
      );
    } catch {
      return { ok: false, reason: "failed" };
    }
    if (!found) return { ok: false, reason: "unknown" };
    if (this.deps.isRegistered(workspaceId)) return this.switchTo(workspaceId, gate.userId);
    const entry = wellFormed(found.raw);
    if (!entry) return { ok: false, reason: "not-openable" };

    let row: OpenRow;
    try {
      row = await this.rowOf(entry);
    } catch {
      return { ok: false, reason: "not-openable" };
    }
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

    const changed = this.stillSignedInAs(gate.userId);
    if (changed) return changed;
    // The checks above awaited: look again, so a registration made meanwhile is never "added"
    // a second time (the registry would write a copy id into the folder).
    if (this.deps.isRegistered(workspaceId)) return this.switchTo(workspaceId, gate.userId);
    // Bounded like the identity read: a provider path that answered once can still stall. The
    // guard in `openFromDirectory` releases either way. An abandoned registration that finishes
    // later is safe: the registry only adopts a folder whose identity is this id, never twice.
    const registered = await boundedProbe<{ ok: true; id: string } | { ok: false } | "timeout">(
      this.deps.register(folder, workspaceId).catch(() => ({ ok: false as const })),
      "timeout",
      this.deps.registerMs ?? SYNCED_PROBE_TIMEOUT_MS,
    );
    if (registered === "timeout") return { ok: false, reason: "waiting" };
    if (!registered.ok || registered.id !== workspaceId) return { ok: false, reason: "failed" };
    return this.switchTo(workspaceId, gate.userId);
  }

  /**
   * The entry is in this user's directory (it came from the list), so the local row is marked
   * published first: the update-only refresh after the switch then adds this installation's
   * seenOn line, also when an earlier attempt registered the folder and gave up waiting.
   */
  private async switchTo(workspaceId: string, userId: string): Promise<DirectoryOpenResult> {
    const changed = this.stillSignedInAs(userId);
    if (changed) return changed;
    await this.deps.setPublished(workspaceId, userId).catch(() => false);
    const changedAfterPublish = this.stillSignedInAs(userId);
    if (changedAfterPublish) return changedAfterPublish;
    const result = await this.deps.switchTo(workspaceId).catch(() => ({ ok: false }));
    return result.ok ? { ok: true } : { ok: false, reason: "switch-refused" };
  }

  async removeFromAccount(
    workspaceId: string,
  ): Promise<{ ok: true } | { ok: false; reason: "signed-out" | "flag-off" | "failed" }> {
    const gate = this.gate();
    if (typeof gate === "string") return { ok: false, reason: gate };
    try {
      return (await this.deps.removeEntry(workspaceId)) === "ok"
        ? { ok: true }
        : { ok: false, reason: "failed" };
    } catch {
      return { ok: false, reason: "failed" };
    }
  }
}
