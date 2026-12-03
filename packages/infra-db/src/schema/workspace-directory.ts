import type { DirectoryConnection, SeenOnLine } from "@kaipu/domain/schemas";
import { index, jsonb, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import { createTable } from "../utils/table-creator";
import { userTable } from "./auth";

/**
 * One published workspace reference per (user, workspace id) (ADR 0072). The primary key is the
 * pair, so a stranger who knows an id only ever collides inside their own account. The rows go
 * with the account through the cascade, like the cloud tables.
 */
export const workspaceDirectoryEntryTable = createTable(
  "workspace_directory_entry",
  {
    userId: text("user_id")
      .notNull()
      .references(() => userTable.id, { onDelete: "cascade" }),
    workspaceId: text("workspace_id").notNull(),
    name: text("name").notNull(),
    color: text("color").notNull(),
    initials: text("initials").notNull(),
    connection: jsonb("connection").$type<DirectoryConnection>().notNull(),
    seenOn: jsonb("seen_on").$type<SeenOnLine[]>().default([]).notNull(),
    publishedAt: timestamp("published_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.workspaceId] }),
    index("workspace_directory_entry_user_idx").on(t.userId, t.publishedAt),
  ],
);
