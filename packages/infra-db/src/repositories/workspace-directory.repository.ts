import type { IWorkspaceDirectoryRepository } from "@kaipu/domain/repositories";
import {
  DIRECTORY_MAX_ENTRIES,
  DirectoryLimitError,
  mergeSeenOn,
  type DirectoryEntry,
  type PublishEntryInput,
  type RefreshEntryInput,
  type SeenOnLine,
} from "@kaipu/domain/schemas";
import { and, asc, eq, sql } from "drizzle-orm";
import type { DatabaseClient } from "../client";
import { workspaceDirectoryEntryTable as entries } from "../schema/workspace-directory";

type Row = typeof entries.$inferSelect;

// Why compare-and-set: apps/documentation/src/content/docs/backend/workspace-directory-api.md
const CAS_ATTEMPTS = 5;

function toEntry(row: Row): DirectoryEntry {
  return {
    workspaceId: row.workspaceId,
    name: row.name,
    color: row.color as DirectoryEntry["color"],
    initials: row.initials,
    connection: row.connection,
    seenOn: row.seenOn,
    publishedAt: row.publishedAt,
    updatedAt: row.updatedAt,
  };
}

export class WorkspaceDirectoryRepository implements IWorkspaceDirectoryRepository {
  constructor(private db: DatabaseClient) {}

  private scope(userId: string, workspaceId: string) {
    return and(eq(entries.userId, userId), eq(entries.workspaceId, workspaceId));
  }

  async list(userId: string): Promise<DirectoryEntry[]> {
    const rows = await this.db
      .select()
      .from(entries)
      .where(eq(entries.userId, userId))
      .orderBy(asc(entries.publishedAt));
    return rows.map(toEntry);
  }

  async upsert(
    userId: string,
    workspaceId: string,
    input: PublishEntryInput,
    now: Date,
  ): Promise<DirectoryEntry> {
    const [existing] = await this.db
      .select({ id: entries.workspaceId })
      .from(entries)
      .where(this.scope(userId, workspaceId));
    if (!existing) {
      // Why the cap is soft: apps/documentation/src/content/docs/backend/workspace-directory-api.md
      const [counted] = await this.db
        .select({ n: sql<number>`count(*)::int` })
        .from(entries)
        .where(eq(entries.userId, userId));
      if ((counted?.n ?? 0) >= DIRECTORY_MAX_ENTRIES) throw new DirectoryLimitError();
    }
    const fields = {
      name: input.name,
      color: input.color,
      initials: input.initials,
      connection: input.connection,
      updatedAt: now,
    };
    const [row] = await this.db
      .insert(entries)
      .values({ userId, workspaceId, ...fields, publishedAt: now })
      .onConflictDoUpdate({ target: [entries.userId, entries.workspaceId], set: fields })
      .returning();
    if (!row) throw new Error("The workspace directory upsert returned no row");
    const seen = input.seenOn;
    if (!seen) return toEntry(row);
    return (
      (await this.mutateSeenOn(userId, workspaceId, now, (l) => mergeSeenOn(l, seen, now))) ??
      toEntry(row)
    );
  }

  async update(
    userId: string,
    workspaceId: string,
    input: RefreshEntryInput,
    now: Date,
  ): Promise<DirectoryEntry | null> {
    const { seenOn, ...fields } = input;
    const defined = Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined));
    if (seenOn) {
      return this.mutateSeenOn(
        userId,
        workspaceId,
        now,
        (l) => mergeSeenOn(l, seenOn, now),
        defined,
      );
    }
    const [row] = await this.db
      .update(entries)
      .set({ ...defined, updatedAt: now })
      .where(this.scope(userId, workspaceId))
      .returning();
    return row ? toEntry(row) : null;
  }

  async delete(userId: string, workspaceId: string): Promise<void> {
    await this.db.delete(entries).where(this.scope(userId, workspaceId));
  }

  async removeSeenOn(
    userId: string,
    workspaceId: string,
    installationId: string,
    now: Date,
  ): Promise<DirectoryEntry | null> {
    return this.mutateSeenOn(userId, workspaceId, now, (l) =>
      l.filter((x) => x.installationId !== installationId),
    );
  }

  private async mutateSeenOn(
    userId: string,
    workspaceId: string,
    now: Date,
    change: (lines: SeenOnLine[]) => SeenOnLine[],
    fields: Partial<typeof entries.$inferInsert> = {},
  ): Promise<DirectoryEntry | null> {
    for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
      const [current] = await this.db.select().from(entries).where(this.scope(userId, workspaceId));
      if (!current) return null;
      const [row] = await this.db
        .update(entries)
        .set({ ...fields, seenOn: change(current.seenOn), updatedAt: now })
        .where(
          and(
            this.scope(userId, workspaceId),
            sql`${entries.seenOn} = ${JSON.stringify(current.seenOn)}::jsonb`,
          ),
        )
        .returning();
      if (row) return toEntry(row);
    }
    throw new Error("The workspace directory entry kept changing; try again");
  }
}
