/**
 * App tables. Better Auth's tables live in its component.
 *
 * Times are numbers in milliseconds. Ids that the old Postgres schema owned (asset, revision,
 * workspace) stay as strings, and `userId` is the Better Auth component's user id.
 *
 * Convex has no unique constraint. Every write that relied on one (user + asset, user + intent
 * key, storage key, one storage account and one subscription per user, user + workspace, one
 * rate-limit row per key) reads through the index first, in the same mutation.
 */
import { DIRECTORY_PROVIDERS } from "@kaipu/domain/schemas";
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

const literals = <T extends string>(values: readonly T[]) =>
  v.union(...values.map((value) => v.literal(value)));

export const directoryConnection = v.union(
  v.object({ kind: v.literal("local") }),
  v.object({
    kind: v.literal("cloud-folder"),
    provider: literals(DIRECTORY_PROVIDERS),
    account: v.string(),
    root: v.string(),
    folder: v.string(),
  }),
);

export default defineSchema({
  /** Accounts waiting out the grace period before they are deleted. */
  accountDeletions: defineTable({
    userId: v.string(),
    requestedAt: v.number(),
    scheduledAt: v.number(),
    /** For the last email, captured when the deletion was asked for. */
    locale: v.union(v.literal("en"), v.literal("es")),
  })
    .index("by_user", ["userId"])
    .index("by_scheduled", ["scheduledAt"]),

  cloudAssets: defineTable({
    userId: v.string(),
    assetId: v.string(),
    kind: v.union(v.literal("recording"), v.literal("screenshot")),
    title: v.string(),
    currentRevisionId: v.optional(v.string()),
    /** `currentRevisionId !== undefined`, stored so the library can be listed from an index. */
    hasCurrentRevision: v.boolean(),
    durationSeconds: v.number(),
    derivedFromAssetId: v.optional(v.string()),
    autoUploadExcluded: v.boolean(),
    createdAt: v.number(),
    updatedAt: v.number(),
    deletedAt: v.optional(v.number()),
  })
    .index("by_user_asset", ["userId", "assetId"])
    .index("by_user_current_created", ["userId", "hasCurrentRevision", "createdAt", "assetId"]),

  cloudRevisions: defineTable({
    revisionId: v.string(),
    userId: v.string(),
    assetId: v.string(),
    intentKey: v.string(),
    status: v.union(
      v.literal("reserved"),
      v.literal("ready"),
      v.literal("deleting"),
      v.literal("expired"),
      v.literal("deleted"),
    ),
    storageKey: v.string(),
    thumbnailKey: v.optional(v.string()),
    contentType: v.string(),
    sizeBytes: v.number(),
    thumbnailBytes: v.number(),
    contentSha256: v.string(),
    reservedBytes: v.number(),
    ticketExpiresAt: v.number(),
    verifiedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_revision", ["revisionId"])
    .index("by_user_intent", ["userId", "intentKey"])
    .index("by_storage_key", ["storageKey"])
    .index("by_thumbnail_key", ["thumbnailKey"])
    .index("by_user_asset", ["userId", "assetId"])
    .index("by_user_status", ["userId", "status"])
    .index("by_status_ticket", ["status", "ticketExpiresAt"]),

  cloudStorageAccounts: defineTable({
    userId: v.string(),
    usedBytes: v.number(),
    reservedBytes: v.number(),
    pendingUploads: v.number(),
    updatedAt: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_updated", ["updatedAt"]),

  cloudControl: defineTable({
    id: v.literal("global"),
    uploadsEnabled: v.boolean(),
    updatedAt: v.number(),
  }),

  /** The account is already gone when the sweep runs: this holds the user id only. */
  cloudPurge: defineTable({
    userId: v.string(),
    status: v.union(v.literal("pending"), v.literal("done")),
    attempts: v.number(),
    lastError: v.optional(v.string()),
    doneAt: v.optional(v.number()),
    /** No purge chain takes the job before this: one holds it, or it waits for upload links. */
    leasedUntil: v.optional(v.number()),
    createdAt: v.number(),
  })
    /** Attempts first, so jobs that used theirs up never hide the ones still to run. */
    .index("by_status_attempts", ["status", "attempts", "createdAt"]),

  subscriptions: defineTable({
    userId: v.string(),
    plan: v.string(),
    status: v.union(v.literal("active"), v.literal("canceled"), v.literal("past_due")),
    currentPeriodEnd: v.optional(v.number()),
    provider: v.union(v.literal("manual"), v.literal("stripe"), v.literal("autumn")),
    providerRef: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_user", ["userId"]),

  /** Append-only history, never read for permissions: see features/pro-mode.md. */
  subscriptionEvents: defineTable({
    userId: v.string(),
    kind: v.union(v.literal("granted"), v.literal("renewed"), v.literal("revoked")),
    source: v.union(v.literal("ops"), v.literal("command")),
    plan: v.string(),
    months: v.optional(v.number()),
    periodStart: v.optional(v.number()),
    periodEnd: v.optional(v.number()),
    note: v.optional(v.string()),
    createdAt: v.number(),
  }).index("by_user", ["userId"]),

  workspaceDirectoryEntries: defineTable({
    userId: v.string(),
    workspaceId: v.string(),
    name: v.string(),
    color: v.string(),
    initials: v.string(),
    connection: directoryConnection,
    seenOn: v.array(
      v.object({ installationId: v.string(), label: v.string(), lastSeenAt: v.string() }),
    ),
    publishedAt: v.number(),
    updatedAt: v.number(),
  }).index("by_user_workspace", ["userId", "workspaceId"]),

  /** One fixed window per key; the key holds a hash, never an address or an email. */
  rateLimits: defineTable({
    key: v.string(),
    count: v.number(),
    expiresAt: v.number(),
  })
    .index("by_key", ["key"])
    .index("by_expires", ["expiresAt"]),

  /** One-time messages for the account owner, such as "your password was removed". */
  accountNotices: defineTable({
    userId: v.string(),
    kind: v.literal("credential-dropped"),
    createdAt: v.number(),
    expiresAt: v.number(),
  })
    .index("by_user", ["userId", "kind"])
    .index("by_expires", ["expiresAt"]),

  /**
   * One row per normalized email that may not sign in. `invited` is left from before invitations
   * moved to the Admin Kit component; `accessRules.moveInvitations` empties it.
   */
  accessRules: defineTable({
    email: v.string(),
    kind: v.union(v.literal("invited"), v.literal("blocked")),
    /** Why, in the operator's words. Only operators read it. */
    reason: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_email", ["email"])
    .index("by_kind_email", ["kind", "email"])
    .index("by_kind_created", ["kind", "createdAt"]),
});
