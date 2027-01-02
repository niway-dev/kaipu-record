import { describe, expect, it } from "vitest";

import { components } from "../convex/_generated/api";
import { createAuth } from "../convex/auth";
import {
  browser,
  deployment,
  events,
  network,
  signUp,
  setupTestDeployment,
  userByEmail,
} from "./helpers";

setupTestDeployment();

describe("deleting a user", () => {
  it("removes their app rows, keeps everyone else's and queues the storage sweep", async () => {
    const t = deployment();
    await signUp(browser(t), "ada@example.com");
    await signUp(browser(t), "grace@example.com");
    const ada = (await userByEmail(t, "ada@example.com"))._id;
    const grace = (await userByEmail(t, "grace@example.com"))._id;

    const now = Date.now();
    await t.run(async (ctx) => {
      for (const userId of [ada, grace]) {
        await ctx.db.insert("cloudAssets", {
          userId,
          assetId: "asset",
          kind: "recording",
          title: "t",
          hasCurrentRevision: false,
          durationSeconds: 1,
          autoUploadExcluded: false,
          createdAt: now,
          updatedAt: now,
        });
        await ctx.db.insert("cloudRevisions", {
          revisionId: `rev-${userId}`,
          userId,
          assetId: "asset",
          intentKey: "intent",
          status: "reserved",
          storageKey: `key-${userId}`,
          contentType: "video/mp4",
          sizeBytes: 1,
          thumbnailBytes: 0,
          contentSha256: "sha",
          reservedBytes: 1,
          ticketExpiresAt: now,
          createdAt: now,
          updatedAt: now,
        });
        await ctx.db.insert("cloudStorageAccounts", {
          userId,
          usedBytes: 0,
          reservedBytes: 1,
          pendingUploads: 1,
          updatedAt: now,
        });
        await ctx.db.insert("subscriptions", {
          userId,
          plan: "free",
          status: "active",
          provider: "manual",
          createdAt: now,
          updatedAt: now,
        });
        await ctx.db.insert("subscriptionEvents", {
          userId,
          kind: "granted",
          source: "ops",
          plan: "pro",
          months: 3,
          periodStart: now,
          periodEnd: now + 1,
          createdAt: now,
        });
        await ctx.db.insert("workspaceDirectoryEntries", {
          userId,
          workspaceId: "w",
          name: "W",
          color: "blue",
          initials: "W",
          connection: { kind: "local" },
          seenOn: [],
          publishedAt: now,
          updatedAt: now,
        });
        await ctx.db.insert("accountNotices", {
          userId,
          kind: "credential-dropped",
          createdAt: now,
          expiresAt: now + 1,
        });
      }
    });

    network.logs = [];
    await t.run(async (ctx) => {
      const context = await createAuth(ctx).$context;
      await context.internalAdapter.deleteUser(ada);
    });

    await t.run(async (ctx) => {
      for (const table of [
        "cloudAssets",
        "cloudRevisions",
        "cloudStorageAccounts",
        "subscriptions",
        "subscriptionEvents",
        "workspaceDirectoryEntries",
        "accountNotices",
      ] as const) {
        const owners = (await ctx.db.query(table).collect()).map((row) => row.userId);
        expect(owners, table).toEqual([grace]);
      }
      expect(await ctx.db.query("cloudPurge").collect()).toMatchObject([
        { userId: ada, status: "pending", attempts: 0 },
      ]);
    });

    // Ids and counts only: no email, name or title.
    expect(events()).toContainEqual({
      name: "user.deleted",
      userId: ada,
      rows: 7,
      ts: expect.any(String),
    });
    expect(network.logs.join("\n")).not.toContain("ada@example.com");
  });

  it("removes the user's feature grants from the Admin Kit component", async () => {
    const t = deployment();
    await signUp(browser(t), "ada@example.com");
    await signUp(browser(t), "grace@example.com");
    const ada = (await userByEmail(t, "ada@example.com"))._id;
    const grace = (await userByEmail(t, "grace@example.com"))._id;
    const now = Date.now();
    await t.run(async (ctx) => {
      for (const [userId, key] of [
        [ada, "synced-workspaces"],
        [ada, "workspace-directory"],
        [grace, "synced-workspaces"],
      ] as const) {
        await ctx.runMutation(components.adminKit.store.write, {
          op: "create",
          model: "featureGrant",
          data: {
            userId,
            key,
            source: "granted",
            decidedBy: "ops",
            createdAt: now,
          },
        });
      }
    });

    await t.run(async (ctx) => {
      const context = await createAuth(ctx).$context;
      await context.internalAdapter.deleteUser(ada);
    });

    const remaining = (await t.run((ctx) =>
      ctx.runQuery(components.adminKit.store.read, {
        op: "findMany",
        model: "featureGrant",
        query: {},
      }),
    )) as Array<{ userId: string; key: string }>;
    expect(remaining.map(({ userId, key }) => ({ userId, key }))).toEqual([
      { userId: grace, key: "synced-workspaces" },
    ]);
  });
});
