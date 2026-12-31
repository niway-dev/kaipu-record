import type {
  DirectoryEntry,
  PublishEntryInput,
  RefreshEntryInput,
} from "../schemas/workspace-directory";

/** Why every method takes the user id first: features/workspace-directory and backend/workspace-directory-api. */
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
