import type { ICloudAssetRepository } from "@kaipu/domain/repositories";
import { accountPrefixes, type CloudRevision } from "@kaipu/domain/schemas";
import type { IStorageService } from "@kaipu/domain/services";
import { ticketWindowClosed } from "./ticket-window";

/** Statuses whose revision still owns its object: never touched by this sweep. */
const LIVE: ReadonlySet<CloudRevision["status"]> = new Set(["reserved", "ready", "deleting"]);

/**
 * A v2 key is `<prefix><assetId>/<revisionId>.<ext>` — two segments after the account prefix.
 * Legacy `recording` keys (`videos/<userId>/<id>.<ext>`) have one and are left alone until
 * cloud-01 Task 12 drops that table; anything else unexpected is left alone too.
 */
function isRevisionKey(key: string, prefix: string): boolean {
  return key.slice(prefix.length).split("/").length === 2;
}

export const ORPHAN_SLOT_MS = 15 * 60 * 1000;

/** Storage-vs-revision orphan backstop; see docs/features/cloud-server-cleanup.md. */
export async function sweepOrphanObjects(params: {
  assets: ICloudAssetRepository;
  storage: IStorageService;
  now: Date;
  since: Date;
  accountLimit: number;
  pageLimit: number;
  deleteLimit: number;
}): Promise<{ accounts: number; deleted: number; skipped: number }> {
  const slot = Math.floor(params.now.getTime() / ORPHAN_SLOT_MS);
  const userIds = await params.assets.listAccountsTouchedSince(
    params.since,
    params.accountLimit,
    slot,
  );
  let deleted = 0;
  let skipped = 0;
  let processedAccounts = 0;
  for (const userId of userIds) {
    const allPrefixes = accountPrefixes(userId);
    const shift = ((slot % allPrefixes.length) + allPrefixes.length) % allPrefixes.length;
    const prefixes = [...allPrefixes.slice(shift), ...allPrefixes.slice(0, shift)];
    let pages = 0;
    let deleteAttempts = 0;
    let accountCapped = false;
    let accountProcessed = false;
    for (const prefix of prefixes) {
      if (accountCapped) break;
      let cursor: string | undefined;
      while (true) {
        if (pages >= params.pageLimit) {
          accountCapped = true;
          break;
        }
        const page = await params.storage.listObjectKeys(prefix, cursor);
        pages += 1;
        accountProcessed = true;
        cursor = page.nextCursor ?? undefined;
        const candidates = page.keys.filter((key) => {
          if (isRevisionKey(key, prefix)) return true;
          skipped += 1;
          return false;
        });
        if (candidates.length > 0) {
          const revisions = await params.assets.findRevisionsByStorageKeys(userId, candidates);
          const owner = new Map<string, CloudRevision>();
          for (const revision of revisions) {
            owner.set(revision.storageKey, revision);
            if (revision.thumbnailKey) owner.set(revision.thumbnailKey, revision);
          }
          for (const key of candidates) {
            const revision = owner.get(key);
            if (revision && LIVE.has(revision.status)) continue;
            if (revision && !ticketWindowClosed(revision.ticketExpiresAt, params.now)) {
              skipped += 1;
              continue;
            }
            if (deleteAttempts >= params.deleteLimit) {
              accountCapped = true;
              break;
            }
            deleteAttempts += 1;
            try {
              await params.storage.deleteObject(key);
              deleted += 1;
            } catch {
              skipped += 1;
            }
          }
        }
        if (accountCapped || !cursor) break;
      }
    }
    if (accountProcessed) processedAccounts += 1;
  }
  return { accounts: processedAccounts, deleted, skipped };
}
