/**
 * `ICloudAssetRepository` for an action: each method is one call to `cloud/assets.ts`, so a write
 * is one Convex transaction. Built per call from `ctx`.
 */
import type {
  AccountUsage,
  AssetPage,
  ICloudAssetRepository,
  ReserveOutcome,
  ReserveRevisionData,
} from "@kaipu/domain/repositories";
import { AssetConflictError, type CloudAsset, type CloudRevision } from "@kaipu/domain/schemas";
import type { Infer } from "convex/values";

import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import type { assetRecord, revisionRecord } from "../cloud/assets";

export type RunCtx = Pick<ActionCtx, "runQuery" | "runMutation">;

function toAsset(record: Infer<typeof assetRecord>): CloudAsset {
  return {
    ...record,
    createdAt: new Date(record.createdAt),
    updatedAt: new Date(record.updatedAt),
    deletedAt: record.deletedAt === null ? null : new Date(record.deletedAt),
  };
}

function toRevision(record: Infer<typeof revisionRecord>): CloudRevision {
  return {
    ...record,
    ticketExpiresAt: new Date(record.ticketExpiresAt),
    verifiedAt: record.verifiedAt === null ? null : new Date(record.verifiedAt),
    createdAt: new Date(record.createdAt),
    updatedAt: new Date(record.updatedAt),
  };
}

const optionalRevision = (record: Infer<typeof revisionRecord> | null) =>
  record ? toRevision(record) : null;

/** Keys looked up per query, well under the index reads one transaction may make. */
const KEYS_PER_QUERY = 200;

export class ConvexCloudAssetRepository implements ICloudAssetRepository {
  constructor(private ctx: RunCtx) {}

  async reserve(data: ReserveRevisionData): Promise<ReserveOutcome> {
    const outcome = await this.ctx.runMutation(internal.cloud.assets.reserve, {
      ...data,
      ticketExpiresAt: data.ticketExpiresAt.getTime(),
    });
    // An error class does not survive a function boundary, so the mutation returns a value.
    if (outcome.kind === "conflict") throw new AssetConflictError(outcome.message);
    if (outcome.kind !== "reserved") return outcome;
    return {
      kind: "reserved",
      asset: toAsset(outcome.asset),
      revision: toRevision(outcome.revision),
    };
  }

  async findByIntentKey(userId: string, intentKey: string): Promise<CloudRevision | null> {
    return optionalRevision(
      await this.ctx.runQuery(internal.cloud.assets.findByIntentKey, { userId, intentKey }),
    );
  }

  async findRevision(
    userId: string,
    assetId: string,
    revisionId: string,
  ): Promise<CloudRevision | null> {
    return optionalRevision(
      await this.ctx.runQuery(internal.cloud.assets.findRevision, { userId, assetId, revisionId }),
    );
  }

  async findAsset(
    userId: string,
    assetId: string,
  ): Promise<{ asset: CloudAsset; current: CloudRevision | null } | null> {
    const found = await this.ctx.runQuery(internal.cloud.assets.findAsset, { userId, assetId });
    return found ? { asset: toAsset(found.asset), current: optionalRevision(found.current) } : null;
  }

  async extendTicket(userId: string, revisionId: string, ticketExpiresAt: Date): Promise<boolean> {
    return this.ctx.runMutation(internal.cloud.assets.extendTicket, {
      userId,
      revisionId,
      ticketExpiresAt: ticketExpiresAt.getTime(),
    });
  }

  async markReady(
    userId: string,
    revisionId: string,
    verifiedAt: Date,
  ): Promise<CloudRevision | null> {
    return optionalRevision(
      await this.ctx.runMutation(internal.cloud.assets.markReady, {
        userId,
        revisionId,
        verifiedAt: verifiedAt.getTime(),
      }),
    );
  }

  async release(
    userId: string,
    revisionId: string,
    opts?: { ticketExpiredBy?: Date },
  ): Promise<CloudRevision | null> {
    return optionalRevision(
      await this.ctx.runMutation(internal.cloud.assets.release, {
        userId,
        revisionId,
        ticketExpiredBy: opts?.ticketExpiredBy?.getTime(),
      }),
    );
  }

  async beginDelete(userId: string, revisionId: string): Promise<CloudRevision | null> {
    return optionalRevision(
      await this.ctx.runMutation(internal.cloud.assets.beginDelete, { userId, revisionId }),
    );
  }

  async finishDelete(userId: string, revisionId: string): Promise<CloudRevision | null> {
    return optionalRevision(
      await this.ctx.runMutation(internal.cloud.assets.finishDelete, { userId, revisionId }),
    );
  }

  async setAutoUploadExcluded(
    userId: string,
    assetId: string,
    excluded: boolean,
  ): Promise<CloudAsset | null> {
    const record = await this.ctx.runMutation(internal.cloud.assets.setAutoUploadExcluded, {
      userId,
      assetId,
      excluded,
    });
    return record ? toAsset(record) : null;
  }

  async listAssets(
    userId: string,
    params: { cursor: string | null; limit: number },
  ): Promise<AssetPage> {
    const page = await this.ctx.runQuery(internal.cloud.assets.listAssets, { userId, ...params });
    return {
      items: page.items.map((item) => ({
        asset: toAsset(item.asset),
        current: optionalRevision(item.current),
      })),
      nextCursor: page.nextCursor,
    };
  }

  async usage(userId: string): Promise<AccountUsage> {
    return this.ctx.runQuery(internal.cloud.assets.usage, { userId });
  }

  async reconcile(userId: string): Promise<AccountUsage> {
    return this.ctx.runMutation(internal.cloud.assets.reconcile, { userId });
  }

  async listReservedExpiredBefore(before: Date, limit: number): Promise<CloudRevision[]> {
    const records = await this.ctx.runQuery(internal.cloud.assets.listReservedExpiredBefore, {
      before: before.getTime(),
      limit,
    });
    return records.map(toRevision);
  }

  async listDeleting(limit: number, ticketExpiredBy: Date): Promise<CloudRevision[]> {
    const records = await this.ctx.runQuery(internal.cloud.assets.listDeleting, {
      limit,
      ticketExpiredBy: ticketExpiredBy.getTime(),
    });
    return records.map(toRevision);
  }

  async findRevisionsByStorageKeys(userId: string, keys: string[]): Promise<CloudRevision[]> {
    const found = new Map<string, CloudRevision>();
    for (let start = 0; start < keys.length; start += KEYS_PER_QUERY) {
      const records = await this.ctx.runQuery(internal.cloud.assets.findRevisionsByStorageKeys, {
        userId,
        keys: keys.slice(start, start + KEYS_PER_QUERY),
      });
      for (const record of records) found.set(record.revisionId, toRevision(record));
    }
    return [...found.values()];
  }

  async listAccountsTouchedSince(since: Date, limit: number): Promise<string[]> {
    return this.ctx.runQuery(internal.cloud.assets.listAccountsTouchedSince, {
      since: since.getTime(),
      limit,
    });
  }
}
