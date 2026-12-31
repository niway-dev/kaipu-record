/**
 * One internal function per method of `ICloudAssetRepository`, called by
 * `lib/cloudAssetRepository.ts`. Every method that writes is exactly one mutation, so the reads
 * it decides on and the rows it changes are one transaction.
 *
 * Times cross this boundary as milliseconds.
 */
import { fitsIn } from "@kaipu/domain/capacity";
import { decodeAssetCursor, encodeAssetCursor } from "@kaipu/domain/schemas";
import { v } from "convex/values";

import type { Doc } from "../_generated/dataModel";
import { internalMutation, internalQuery, type QueryCtx } from "../_generated/server";
import schema from "../schema";

const assetFields = schema.tables.cloudAssets.validator.fields;
const revisionFields = schema.tables.cloudRevisions.validator.fields;

export const assetRecord = v.object({
  userId: assetFields.userId,
  assetId: assetFields.assetId,
  kind: assetFields.kind,
  title: assetFields.title,
  currentRevisionId: v.union(v.string(), v.null()),
  durationSeconds: assetFields.durationSeconds,
  derivedFromAssetId: v.union(v.string(), v.null()),
  autoUploadExcluded: assetFields.autoUploadExcluded,
  createdAt: assetFields.createdAt,
  updatedAt: assetFields.updatedAt,
  deletedAt: v.union(v.number(), v.null()),
});

export const revisionRecord = v.object({
  ...revisionFields,
  thumbnailKey: v.union(v.string(), v.null()),
  verifiedAt: v.union(v.number(), v.null()),
});

const assetWithCurrent = v.object({
  asset: assetRecord,
  current: v.union(revisionRecord, v.null()),
});

const usageRecord = v.object({
  usedBytes: v.number(),
  reservedBytes: v.number(),
  pendingUploads: v.number(),
});

function toAssetRecord(doc: Doc<"cloudAssets">) {
  const { _id, _creationTime, hasCurrentRevision: _hasCurrentRevision, ...asset } = doc;
  return {
    ...asset,
    currentRevisionId: asset.currentRevisionId ?? null,
    derivedFromAssetId: asset.derivedFromAssetId ?? null,
    deletedAt: asset.deletedAt ?? null,
  };
}

function toRevisionRecord(doc: Doc<"cloudRevisions">) {
  const { _id, _creationTime, ...revision } = doc;
  return {
    ...revision,
    thumbnailKey: revision.thumbnailKey ?? null,
    verifiedAt: revision.verifiedAt ?? null,
  };
}

function assetDoc(ctx: QueryCtx, userId: string, assetId: string) {
  return ctx.db
    .query("cloudAssets")
    .withIndex("by_user_asset", (q) => q.eq("userId", userId).eq("assetId", assetId))
    .first();
}

function revisionDoc(ctx: QueryCtx, revisionId: string) {
  return ctx.db
    .query("cloudRevisions")
    .withIndex("by_revision", (q) => q.eq("revisionId", revisionId))
    .first();
}

/** The revision, when it belongs to `userId` and is in `status`. */
async function ownedRevision(
  ctx: QueryCtx,
  userId: string,
  revisionId: string,
  status: Doc<"cloudRevisions">["status"],
) {
  const revision = await revisionDoc(ctx, revisionId);
  return revision && revision.userId === userId && revision.status === status ? revision : null;
}

function accountDoc(ctx: QueryCtx, userId: string) {
  return ctx.db
    .query("cloudStorageAccounts")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .first();
}

export const reserve = internalMutation({
  args: {
    userId: v.string(),
    assetId: v.string(),
    intentKey: v.string(),
    revisionId: v.string(),
    kind: assetFields.kind,
    title: v.string(),
    durationSeconds: v.number(),
    derivedFromAssetId: v.union(v.string(), v.null()),
    storageKey: v.string(),
    thumbnailKey: v.union(v.string(), v.null()),
    contentType: v.string(),
    sizeBytes: v.number(),
    thumbnailBytes: v.number(),
    contentSha256: v.string(),
    reservedBytes: v.number(),
    ticketExpiresAt: v.number(),
    capacityBytes: v.union(v.number(), v.null()),
    maxPending: v.number(),
  },
  returns: v.union(
    v.object({ kind: v.literal("reserved"), asset: assetRecord, revision: revisionRecord }),
    v.object({
      kind: v.literal("quota-exceeded"),
      usedBytes: v.number(),
      reservedBytes: v.number(),
    }),
    v.object({ kind: v.literal("too-many-pending") }),
    v.object({ kind: v.literal("conflict"), message: v.string() }),
  ),
  handler: async (ctx, data) => {
    // Every refusal returns before the first write.
    const existing = await assetDoc(ctx, data.userId, data.assetId);
    if (existing?.deletedAt !== undefined) {
      return {
        kind: "conflict" as const,
        message: "The cloud asset was deleted; it cannot receive new revisions",
      };
    }
    const duplicate = await ctx.db
      .query("cloudRevisions")
      .withIndex("by_user_intent", (q) =>
        q.eq("userId", data.userId).eq("intentKey", data.intentKey),
      )
      .first();
    if (duplicate) {
      return {
        kind: "conflict" as const,
        message: "An upload intent with this key already exists",
      };
    }

    const account = await accountDoc(ctx, data.userId);
    const usedBytes = account?.usedBytes ?? 0;
    const reservedBytes = account?.reservedBytes ?? 0;
    const pendingUploads = account?.pendingUploads ?? 0;
    if (pendingUploads >= data.maxPending) return { kind: "too-many-pending" as const };
    if (!fitsIn(usedBytes + reservedBytes + data.reservedBytes, data.capacityBytes)) {
      return { kind: "quota-exceeded" as const, usedBytes, reservedBytes };
    }

    const now = Date.now();
    const counters = {
      usedBytes,
      reservedBytes: reservedBytes + data.reservedBytes,
      pendingUploads: pendingUploads + 1,
      updatedAt: now,
    };
    if (account) await ctx.db.patch(account._id, counters);
    else await ctx.db.insert("cloudStorageAccounts", { userId: data.userId, ...counters });

    const assetId = existing
      ? existing._id
      : await ctx.db.insert("cloudAssets", {
          userId: data.userId,
          assetId: data.assetId,
          kind: data.kind,
          title: data.title,
          hasCurrentRevision: false,
          durationSeconds: data.durationSeconds,
          derivedFromAssetId: data.derivedFromAssetId ?? undefined,
          autoUploadExcluded: false,
          createdAt: now,
          updatedAt: now,
        });
    if (existing) {
      await ctx.db.patch(assetId, {
        title: data.title,
        durationSeconds: data.durationSeconds,
        updatedAt: now,
      });
    }

    const revisionDocId = await ctx.db.insert("cloudRevisions", {
      revisionId: data.revisionId,
      userId: data.userId,
      assetId: data.assetId,
      intentKey: data.intentKey,
      status: "reserved",
      storageKey: data.storageKey,
      thumbnailKey: data.thumbnailKey ?? undefined,
      contentType: data.contentType,
      sizeBytes: data.sizeBytes,
      thumbnailBytes: data.thumbnailBytes,
      contentSha256: data.contentSha256,
      reservedBytes: data.reservedBytes,
      ticketExpiresAt: data.ticketExpiresAt,
      createdAt: now,
      updatedAt: now,
    });

    const asset = await ctx.db.get(assetId);
    const revision = await ctx.db.get(revisionDocId);
    if (!asset || !revision) throw new Error("reserve: a row written above is missing");
    return {
      kind: "reserved" as const,
      asset: toAssetRecord(asset),
      revision: toRevisionRecord(revision),
    };
  },
});

export const findByIntentKey = internalQuery({
  args: { userId: v.string(), intentKey: v.string() },
  returns: v.union(revisionRecord, v.null()),
  handler: async (ctx, { userId, intentKey }) => {
    const revision = await ctx.db
      .query("cloudRevisions")
      .withIndex("by_user_intent", (q) => q.eq("userId", userId).eq("intentKey", intentKey))
      .first();
    return revision ? toRevisionRecord(revision) : null;
  },
});

export const findRevision = internalQuery({
  args: { userId: v.string(), assetId: v.string(), revisionId: v.string() },
  returns: v.union(revisionRecord, v.null()),
  handler: async (ctx, { userId, assetId, revisionId }) => {
    const revision = await revisionDoc(ctx, revisionId);
    return revision && revision.userId === userId && revision.assetId === assetId
      ? toRevisionRecord(revision)
      : null;
  },
});

export const findAsset = internalQuery({
  args: { userId: v.string(), assetId: v.string() },
  returns: v.union(assetWithCurrent, v.null()),
  handler: async (ctx, { userId, assetId }) => {
    const asset = await assetDoc(ctx, userId, assetId);
    if (!asset) return null;
    const current = asset.currentRevisionId
      ? await revisionDoc(ctx, asset.currentRevisionId)
      : null;
    return { asset: toAssetRecord(asset), current: current ? toRevisionRecord(current) : null };
  },
});

export const extendTicket = internalMutation({
  args: { userId: v.string(), revisionId: v.string(), ticketExpiresAt: v.number() },
  returns: v.boolean(),
  handler: async (ctx, { userId, revisionId, ticketExpiresAt }) => {
    const revision = await ownedRevision(ctx, userId, revisionId, "reserved");
    if (!revision) return false;
    await ctx.db.patch(revision._id, { ticketExpiresAt, updatedAt: Date.now() });
    return true;
  },
});

export const markReady = internalMutation({
  args: { userId: v.string(), revisionId: v.string(), verifiedAt: v.number() },
  returns: v.union(revisionRecord, v.null()),
  handler: async (ctx, { userId, revisionId, verifiedAt }) => {
    const revision = await revisionDoc(ctx, revisionId);
    if (!revision || revision.userId !== userId) return null;
    // Already ready (idempotent confirm) or not confirmable: report it, count nothing.
    if (revision.status !== "reserved") {
      return revision.status === "ready" ? toRevisionRecord(revision) : null;
    }
    // Deleted while the upload was in flight: stay reserved, so expiry releases it.
    const asset = await assetDoc(ctx, userId, revision.assetId);
    if (asset?.deletedAt !== undefined) return null;

    const now = Date.now();
    await ctx.db.patch(revision._id, { status: "ready", verifiedAt, updatedAt: now });
    const account = await accountDoc(ctx, userId);
    if (account) {
      await ctx.db.patch(account._id, {
        usedBytes: Math.max(0, account.usedBytes + revision.reservedBytes),
        reservedBytes: Math.max(0, account.reservedBytes - revision.reservedBytes),
        pendingUploads: Math.max(0, account.pendingUploads - 1),
        updatedAt: now,
      });
    }

    if (asset) {
      // The pointer only moves to a newer revision: confirming an old one late changes nothing.
      const current = asset.currentRevisionId
        ? await revisionDoc(ctx, asset.currentRevisionId)
        : null;
      const currentIsNewer =
        current !== null &&
        (current.createdAt > revision.createdAt ||
          (current.createdAt === revision.createdAt && current.revisionId > revision.revisionId));
      if (!currentIsNewer) {
        await ctx.db.patch(asset._id, {
          currentRevisionId: revisionId,
          hasCurrentRevision: true,
          updatedAt: now,
        });
      }
    }
    return toRevisionRecord({ ...revision, status: "ready", verifiedAt, updatedAt: now });
  },
});

export const release = internalMutation({
  args: { userId: v.string(), revisionId: v.string(), ticketExpiredBy: v.optional(v.number()) },
  returns: v.union(revisionRecord, v.null()),
  handler: async (ctx, { userId, revisionId, ticketExpiredBy }) => {
    const revision = await ownedRevision(ctx, userId, revisionId, "reserved");
    if (!revision) return null;
    // Same transaction as the status check: a resumed intent that extended the ticket wins.
    if (ticketExpiredBy !== undefined && revision.ticketExpiresAt > ticketExpiredBy) return null;

    const now = Date.now();
    await ctx.db.patch(revision._id, { status: "expired", updatedAt: now });
    const account = await accountDoc(ctx, userId);
    if (account) {
      await ctx.db.patch(account._id, {
        reservedBytes: Math.max(0, account.reservedBytes - revision.reservedBytes),
        pendingUploads: Math.max(0, account.pendingUploads - 1),
        updatedAt: now,
      });
    }
    return toRevisionRecord({ ...revision, status: "expired", updatedAt: now });
  },
});

export const beginDelete = internalMutation({
  args: { userId: v.string(), revisionId: v.string() },
  returns: v.union(revisionRecord, v.null()),
  handler: async (ctx, { userId, revisionId }) => {
    const revision = await ownedRevision(ctx, userId, revisionId, "ready");
    if (!revision) return null;

    // No counter change: `deleting` bytes stay in `used` until the object is gone.
    const now = Date.now();
    await ctx.db.patch(revision._id, { status: "deleting", updatedAt: now });
    const asset = await assetDoc(ctx, userId, revision.assetId);
    if (asset && asset.currentRevisionId === revisionId) {
      await ctx.db.patch(asset._id, {
        currentRevisionId: undefined,
        hasCurrentRevision: false,
        autoUploadExcluded: true,
        updatedAt: now,
      });
    }
    return toRevisionRecord({ ...revision, status: "deleting", updatedAt: now });
  },
});

export const finishDelete = internalMutation({
  args: { userId: v.string(), revisionId: v.string() },
  returns: v.union(revisionRecord, v.null()),
  handler: async (ctx, { userId, revisionId }) => {
    const revision = await ownedRevision(ctx, userId, revisionId, "deleting");
    if (!revision) return null;

    const now = Date.now();
    await ctx.db.patch(revision._id, { status: "deleted", updatedAt: now });
    const account = await accountDoc(ctx, userId);
    if (account) {
      await ctx.db.patch(account._id, {
        usedBytes: Math.max(0, account.usedBytes - revision.reservedBytes),
        updatedAt: now,
      });
    }
    return toRevisionRecord({ ...revision, status: "deleted", updatedAt: now });
  },
});

export const setAutoUploadExcluded = internalMutation({
  args: { userId: v.string(), assetId: v.string(), excluded: v.boolean() },
  returns: v.union(assetRecord, v.null()),
  handler: async (ctx, { userId, assetId, excluded }) => {
    const asset = await assetDoc(ctx, userId, assetId);
    if (!asset) return null;
    const changes = { autoUploadExcluded: excluded, updatedAt: Date.now() };
    await ctx.db.patch(asset._id, changes);
    return toAssetRecord({ ...asset, ...changes });
  },
});

export const listAssets = internalQuery({
  args: { userId: v.string(), cursor: v.union(v.string(), v.null()), limit: v.number() },
  returns: v.object({
    items: v.array(assetWithCurrent),
    nextCursor: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, { userId, cursor, limit }) => {
    const after = cursor ? decodeAssetCursor(cursor) : null;
    const wanted = limit + 1;
    let docs: Doc<"cloudAssets">[];
    if (after) {
      // An index range takes one bound, so the page after a cursor is two ranges: the rest of
      // the cursor's millisecond, then everything older.
      const createdAt = after.createdAt.getTime();
      docs = await ctx.db
        .query("cloudAssets")
        .withIndex("by_user_current_created", (q) =>
          q
            .eq("userId", userId)
            .eq("hasCurrentRevision", true)
            .eq("createdAt", createdAt)
            .lt("assetId", after.assetId),
        )
        .order("desc")
        .take(wanted);
      if (docs.length < wanted) {
        docs = docs.concat(
          await ctx.db
            .query("cloudAssets")
            .withIndex("by_user_current_created", (q) =>
              q.eq("userId", userId).eq("hasCurrentRevision", true).lt("createdAt", createdAt),
            )
            .order("desc")
            .take(wanted - docs.length),
        );
      }
    } else {
      docs = await ctx.db
        .query("cloudAssets")
        .withIndex("by_user_current_created", (q) =>
          q.eq("userId", userId).eq("hasCurrentRevision", true),
        )
        .order("desc")
        .take(wanted);
    }

    const page = docs.slice(0, limit);
    const items = [];
    for (const asset of page) {
      const current = asset.currentRevisionId
        ? await revisionDoc(ctx, asset.currentRevisionId)
        : null;
      items.push({
        asset: toAssetRecord(asset),
        current: current ? toRevisionRecord(current) : null,
      });
    }
    const last = page[page.length - 1];
    return {
      items,
      nextCursor:
        docs.length > limit && last
          ? encodeAssetCursor(new Date(last.createdAt), last.assetId)
          : null,
    };
  },
});

export const usage = internalQuery({
  args: { userId: v.string() },
  returns: usageRecord,
  handler: async (ctx, { userId }) => {
    const account = await accountDoc(ctx, userId);
    return {
      usedBytes: account?.usedBytes ?? 0,
      reservedBytes: account?.reservedBytes ?? 0,
      pendingUploads: account?.pendingUploads ?? 0,
    };
  },
});

/** Reads all of the account's revisions in one transaction, so its read limit bounds it. */
export const reconcile = internalMutation({
  args: { userId: v.string() },
  returns: usageRecord,
  handler: async (ctx, { userId }) => {
    const inStatus = (status: Doc<"cloudRevisions">["status"]) =>
      ctx.db
        .query("cloudRevisions")
        .withIndex("by_user_status", (q) => q.eq("userId", userId).eq("status", status))
        .collect();
    const bytes = (revisions: Doc<"cloudRevisions">[]) =>
      revisions.reduce((sum, revision) => sum + revision.reservedBytes, 0);

    const reserved = await inStatus("reserved");
    const counters = {
      usedBytes: bytes(await inStatus("ready")) + bytes(await inStatus("deleting")),
      reservedBytes: bytes(reserved),
      pendingUploads: reserved.length,
    };
    const account = await accountDoc(ctx, userId);
    const updatedAt = Date.now();
    if (account) await ctx.db.patch(account._id, { ...counters, updatedAt });
    else await ctx.db.insert("cloudStorageAccounts", { userId, ...counters, updatedAt });
    return counters;
  },
});

export const listReservedExpiredBefore = internalQuery({
  args: { before: v.number(), limit: v.number() },
  returns: v.array(revisionRecord),
  handler: async (ctx, { before, limit }) => {
    const revisions = await ctx.db
      .query("cloudRevisions")
      .withIndex("by_status_ticket", (q) =>
        q.eq("status", "reserved").lt("ticketExpiresAt", before),
      )
      .take(limit);
    return revisions.map(toRevisionRecord);
  },
});

export const listDeleting = internalQuery({
  args: { limit: v.number(), ticketExpiredBy: v.number() },
  returns: v.array(revisionRecord),
  handler: async (ctx, { limit, ticketExpiredBy }) => {
    const revisions = await ctx.db
      .query("cloudRevisions")
      .withIndex("by_status_ticket", (q) =>
        q.eq("status", "deleting").lte("ticketExpiresAt", ticketExpiredBy),
      )
      .take(limit);
    return revisions.map(toRevisionRecord);
  },
});

export const findRevisionsByStorageKeys = internalQuery({
  args: { userId: v.string(), keys: v.array(v.string()) },
  returns: v.array(revisionRecord),
  handler: async (ctx, { userId, keys }) => {
    // Concurrent: one lookup after another does not fit a page of keys in the query time limit.
    const matches = await Promise.all(
      keys.flatMap((key) => [
        ctx.db
          .query("cloudRevisions")
          .withIndex("by_storage_key", (q) => q.eq("storageKey", key))
          .collect(),
        ctx.db
          .query("cloudRevisions")
          .withIndex("by_thumbnail_key", (q) => q.eq("thumbnailKey", key))
          .collect(),
      ]),
    );
    const found = new Map<string, Doc<"cloudRevisions">>();
    for (const revision of matches.flat()) {
      if (revision.userId === userId) found.set(revision.revisionId, revision);
    }
    return [...found.values()].map(toRevisionRecord);
  },
});

export const listAccountsTouchedSince = internalQuery({
  args: { since: v.number(), limit: v.number() },
  returns: v.array(v.string()),
  handler: async (ctx, { since, limit }) => {
    const accounts = await ctx.db
      .query("cloudStorageAccounts")
      .withIndex("by_updated", (q) => q.gt("updatedAt", since))
      .take(limit);
    return accounts.map((account) => account.userId);
  },
});

/** The account after `after` in user-id order, for a job that walks every account. */
export const nextAccount = internalQuery({
  args: { after: v.optional(v.string()) },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, { after }) => {
    const account = await ctx.db
      .query("cloudStorageAccounts")
      .withIndex("by_user", (q) => (after === undefined ? q : q.gt("userId", after)))
      .first();
    return account?.userId ?? null;
  },
});
