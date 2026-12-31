/** `IWorkspaceDirectoryRepository` for an action, over `workspaceDirectory.ts`. */
import type { IWorkspaceDirectoryRepository } from "@kaipu/domain/repositories";
import {
  DirectoryLimitError,
  type DirectoryEntry,
  type PublishEntryInput,
  type RefreshEntryInput,
} from "@kaipu/domain/schemas";
import type { Infer } from "convex/values";

import { internal } from "../_generated/api";
import type { directoryRow } from "../workspaceDirectory";
import type { RunCtx } from "./cloudAssetRepository";

function toEntry(row: Infer<typeof directoryRow>): DirectoryEntry {
  return {
    ...row,
    color: row.color as DirectoryEntry["color"],
    publishedAt: new Date(row.publishedAt),
    updatedAt: new Date(row.updatedAt),
  };
}

/** The mutations read the clock themselves, so the port's `now` is not sent. */
export class ConvexWorkspaceDirectoryRepository implements IWorkspaceDirectoryRepository {
  constructor(private ctx: RunCtx) {}

  async list(userId: string): Promise<DirectoryEntry[]> {
    const rows = await this.ctx.runQuery(internal.workspaceDirectory.list, { userId });
    return rows.map(toEntry);
  }

  async upsert(
    userId: string,
    workspaceId: string,
    input: PublishEntryInput,
  ): Promise<DirectoryEntry> {
    const row = await this.ctx.runMutation(internal.workspaceDirectory.upsert, {
      userId,
      workspaceId,
      ...input,
    });
    if (!row) throw new DirectoryLimitError();
    return toEntry(row);
  }

  async update(
    userId: string,
    workspaceId: string,
    input: RefreshEntryInput,
  ): Promise<DirectoryEntry | null> {
    const row = await this.ctx.runMutation(internal.workspaceDirectory.update, {
      userId,
      workspaceId,
      ...input,
    });
    return row ? toEntry(row) : null;
  }

  async delete(userId: string, workspaceId: string): Promise<void> {
    await this.ctx.runMutation(internal.workspaceDirectory.remove, { userId, workspaceId });
  }

  async removeSeenOn(
    userId: string,
    workspaceId: string,
    installationId: string,
  ): Promise<DirectoryEntry | null> {
    const row = await this.ctx.runMutation(internal.workspaceDirectory.removeSeenOn, {
      userId,
      workspaceId,
      installationId,
    });
    return row ? toEntry(row) : null;
  }
}
