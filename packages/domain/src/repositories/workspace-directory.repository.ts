import type {
  DirectoryEntry,
  PublishEntryInput,
  RefreshEntryInput,
} from "../schemas/workspace-directory";

/**
 * The signed-in user's workspace directory. Every method takes the user id first and touches
 * only that user's rows. A workspace id alone never grants access, because the same id can
 * exist under two accounts (ADR 0072).
 */
export interface IWorkspaceDirectoryRepository {
  list(userId: string): Promise<DirectoryEntry[]>;
  upsert(
    userId: string,
    workspaceId: string,
    input: PublishEntryInput,
    now: Date,
  ): Promise<DirectoryEntry>;
  update(
    userId: string,
    workspaceId: string,
    input: RefreshEntryInput,
    now: Date,
  ): Promise<DirectoryEntry | null>;
  delete(userId: string, workspaceId: string): Promise<void>;
  removeSeenOn(
    userId: string,
    workspaceId: string,
    installationId: string,
    now: Date,
  ): Promise<DirectoryEntry | null>;
}
