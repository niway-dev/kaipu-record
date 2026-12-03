import type {
  DirectoryEntry,
  PublishEntryInput,
  RefreshEntryInput,
} from "../schemas/workspace-directory";

/**
 * The signed-in user's workspace directory. Every method takes the user id first and touches
 * only that user's rows: a workspace id is never a permission (ADR 0072).
 */
export interface IWorkspaceDirectoryRepository {
  list(userId: string): Promise<DirectoryEntry[]>;
  /** Create or replace the entry. Throws `DirectoryLimitError` when it would be a new entry over the cap. */
  upsert(
    userId: string,
    workspaceId: string,
    input: PublishEntryInput,
    now: Date,
  ): Promise<DirectoryEntry>;
  /** Update only an existing entry; null when there is none (nothing is created). */
  update(
    userId: string,
    workspaceId: string,
    input: RefreshEntryInput,
    now: Date,
  ): Promise<DirectoryEntry | null>;
  /** Idempotent. */
  delete(userId: string, workspaceId: string): Promise<void>;
  /** Remove one installation's line; null when the entry does not exist. */
  removeSeenOn(
    userId: string,
    workspaceId: string,
    installationId: string,
    now: Date,
  ): Promise<DirectoryEntry | null>;
}
