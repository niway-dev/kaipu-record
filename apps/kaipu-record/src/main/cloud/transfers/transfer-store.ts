import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { TRANSFER_ERRORS, type TransferErrorKind } from "@shared/types/cloud-transfers";
import { atomicWriteFile } from "../../library/atomic-write";
import type { PersistedTransfer } from "./transfer-queue";

export interface TransferFileV1 {
  version: 1;
  userId: string;
  transfers: PersistedTransfer[];
}

/**
 * Per-account transfer queue on disk: `userData/cloud-transfers/<userId>.json`, written atomically
 * through a temp file and rename. An unreadable file or an unknown version is kept untouched (a
 * newer app version may own it) and the queue starts empty for that account.
 */
export class TransferStore {
  private readonly writeChains = new Map<string, Promise<void>>();
  private readonly blocked = new Set<string>();

  constructor(private readonly userDataDir: string) {}

  private accountDir(userId: string): string {
    if (!/^[A-Za-z0-9_-]+$/.test(userId))
      throw new Error(`unsafe userId for a transfer store path: ${userId}`);
    return join(this.userDataDir, "cloud-transfers");
  }

  path(userId: string): string {
    return join(this.accountDir(userId), `${userId}.json`);
  }

  async load(userId: string): Promise<PersistedTransfer[]> {
    const path = this.path(userId);
    let text: string;
    try {
      text = await readFile(path, "utf-8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      console.error("transfers.store.unreadable", error);
      this.blocked.add(userId);
      return [];
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      console.error("transfers.store.unreadable", error);
      this.blocked.add(userId);
      return [];
    }
    if (
      !parsed ||
      typeof parsed !== "object" ||
      (parsed as { version?: unknown }).version !== 1 ||
      (parsed as { userId?: unknown }).userId !== userId ||
      !Array.isArray((parsed as { transfers?: unknown }).transfers)
    ) {
      console.error("transfers.store.unreadable", path);
      this.blocked.add(userId);
      return [];
    }
    const transfers: PersistedTransfer[] = [];
    for (const raw of (parsed as TransferFileV1).transfers) {
      const transfer = recoverOnLoad(raw);
      if (transfer) transfers.push(transfer);
    }
    return transfers;
  }

  save(userId: string, transfers: readonly PersistedTransfer[]): Promise<void> {
    if (this.blocked.has(userId)) {
      // Never overwrite a file this build could not understand.
      return Promise.resolve();
    }
    const previous = this.writeChains.get(userId) ?? Promise.resolve();
    const result = previous.then(
      () => this.writeNow(userId, transfers),
      () => this.writeNow(userId, transfers),
    );
    this.writeChains.set(
      userId,
      result.then(
        () => undefined,
        () => undefined,
      ),
    );
    return result;
  }

  private async writeNow(userId: string, transfers: readonly PersistedTransfer[]): Promise<void> {
    const path = this.path(userId);
    await mkdir(this.accountDir(userId), { recursive: true });
    const file: TransferFileV1 = {
      version: 1,
      userId,
      transfers: transfers.map((transfer) => ({
        ...transfer,
        // Progress is memory-only: never resume a byte count that a restart cannot trust.
        bytesDone: IN_FLIGHT.has(transfer.state) ? null : transfer.bytesDone,
      })),
    };
    await atomicWriteFile(path, JSON.stringify(file), "tmp", null);
  }
}

const IN_FLIGHT: ReadonlySet<string> = new Set([
  "preparing",
  "uploading",
  "verifying",
  "downloading",
  "cancelling",
]);

function recoverOnLoad(raw: unknown): PersistedTransfer | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Partial<PersistedTransfer>;
  if (
    typeof candidate.transferId !== "string" ||
    (candidate.direction !== "upload" && candidate.direction !== "download") ||
    typeof candidate.assetId !== "string" ||
    typeof candidate.state !== "string" ||
    typeof candidate.workspaceId !== "string" ||
    typeof candidate.createdAt !== "number" ||
    typeof candidate.updatedAt !== "number"
  ) {
    return null;
  }
  const state = recoverState(candidate.state);
  if (!state) return null;
  return {
    transferId: candidate.transferId,
    direction: candidate.direction,
    assetId: candidate.assetId,
    localId: typeof candidate.localId === "string" ? candidate.localId : null,
    workspaceId: candidate.workspaceId,
    state,
    intentKey: typeof candidate.intentKey === "string" ? candidate.intentKey : null,
    revisionId: typeof candidate.revisionId === "string" ? candidate.revisionId : null,
    // Progress is not persisted across a restart; the item starts from zero.
    attempts: typeof candidate.attempts === "number" ? candidate.attempts : 0,
    bytesTotal: typeof candidate.bytesTotal === "number" ? candidate.bytesTotal : null,
    bytesDone: null,
    error: isTransferError(candidate.error) ? candidate.error : null,
    missingBytes: typeof candidate.missingBytes === "number" ? candidate.missingBytes : null,
    createdAt: candidate.createdAt,
    updatedAt: candidate.updatedAt,
  };
}

function isTransferError(value: unknown): value is TransferErrorKind {
  return typeof value === "string" && (TRANSFER_ERRORS as readonly string[]).includes(value);
}

/** Q4: an upload caught mid-step becomes Interrupted with Retry; a queued item stays queued. */
export function recoverState(state: string): PersistedTransfer["state"] | null {
  if (state === "queued") return "queued";
  if (IN_FLIGHT.has(state)) return "interrupted";
  if (
    state === "paused-offline" ||
    state === "paused-auth" ||
    state === "interrupted" ||
    state === "failed" ||
    state === "deleting"
  ) {
    return state;
  }
  return null;
}
