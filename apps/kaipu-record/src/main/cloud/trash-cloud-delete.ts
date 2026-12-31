// Rationale and contracts: features/library-trash.md
import { isCloudAssetsError } from "./transfers/cloud-assets-client";

export type TrashCloudDeleteOutcome = "deleted" | "wait" | "retry";

export interface TrashCloudDeleterDeps {
  /** The currently signed-in account, paired with its own token. */
  account(): { userId: string; token: string } | null;
  deleteCloudCopy(token: string, assetId: string): Promise<{ deleted: boolean }>;
}

/**
 * Deletes a Trash entry's cloud copy only under the account that owned it. Signed out, or
 * signed in as another account, waits without any request. A not-found answer is success.
 */
export class TrashCloudDeleter {
  constructor(private readonly deps: TrashCloudDeleterDeps) {}

  async delete(userId: string, assetId: string): Promise<TrashCloudDeleteOutcome> {
    const account = this.deps.account();
    if (!account || account.userId !== userId) return "wait";
    try {
      await this.deps.deleteCloudCopy(account.token, assetId);
      return "deleted";
    } catch (error) {
      if (isCloudAssetsError(error)) {
        if (error.kind === "not-available") return "deleted";
        if (error.kind === "unauthorized" || error.kind === "forbidden") return "wait";
      }
      return "retry";
    }
  }
}
