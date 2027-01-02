/**
 * The Convex repositories over an in-process deployment.
 *
 * `makeConvexAssets` also has the shape of the application's in-memory fake: `assets`,
 * `revisions` and `accounts` maps that the scenarios read and write synchronously. They mirror the
 * tables: refreshed after every repository call, and a write to a map reaches the table before
 * the next call.
 */
/// <reference types="vite/client" />
import type { AccountUsage, ICloudAssetRepository } from "@kaipu/domain/repositories";
import type { CloudAsset, CloudRevision } from "@kaipu/domain/schemas";
import { convexTest } from "convex-test";
import { register as registerAdminKit } from "niway-admin-kit-convex/test";

import type { Id } from "../convex/_generated/dataModel";
import { ConvexCloudAssetRepository, type RunCtx } from "../convex/lib/cloudAssetRepository";
import { ConvexCloudPurgeRepository } from "../convex/lib/cloudPurgeRepository";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.{ts,js}");

export const emptyDeployment = () => {
  const t = convexTest(schema, modules);
  registerAdminKit(t);
  return t;
};

/** What an adapter is built from in an action. */
export function runCtx(t: { query: unknown; mutation: unknown }): RunCtx {
  return { runQuery: t.query, runMutation: t.mutation } as RunCtx;
}

class Mirror<V> extends Map<string, V> {
  constructor(private write: (key: string, value: V | null) => void) {
    super();
  }
  override set(key: string, value: V): this {
    this.write(key, value);
    return super.set(key, value);
  }
  override delete(key: string): boolean {
    this.write(key, null);
    return super.delete(key);
  }
  load(entries: Array<[string, V]>): void {
    super.clear();
    for (const [key, value] of entries) super.set(key, value);
  }
}

const millis = (date: Date | null) => date?.getTime();

export function makeConvexAssets() {
  const t = emptyDeployment();
  const repository = new ConvexCloudAssetRepository(runCtx(t));
  const pending: Array<() => Promise<void>> = [];

  const assets = new Mirror<CloudAsset>((key, value) => {
    pending.push(() =>
      t.run(async (ctx) => {
        const rows = await ctx.db.query("cloudAssets").collect();
        const row = rows.find((r) => `${r.userId}/${r.assetId}` === key);
        if (row && value) {
          await ctx.db.patch(row._id, { deletedAt: millis(value.deletedAt) });
        }
      }),
    );
  });

  const revisions = new Mirror<CloudRevision>((key, value) => {
    pending.push(() =>
      t.run(async (ctx) => {
        const rows = await ctx.db.query("cloudRevisions").collect();
        const row = rows.find((r) => r.revisionId === key);
        if (row) await ctx.db.delete(row._id as Id<"cloudRevisions">);
        if (!value) return;
        await ctx.db.insert("cloudRevisions", {
          ...value,
          thumbnailKey: value.thumbnailKey ?? undefined,
          verifiedAt: millis(value.verifiedAt),
          ticketExpiresAt: value.ticketExpiresAt.getTime(),
          createdAt: value.createdAt.getTime(),
          updatedAt: value.updatedAt.getTime(),
        });
      }),
    );
  });

  const accounts = new Mirror<AccountUsage>(() => {
    throw new Error("the scenarios do not write accounting rows");
  });

  const date = (value: number | undefined) => (value === undefined ? null : new Date(value));

  async function refresh(): Promise<void> {
    const tables = await t.run(async (ctx) => ({
      assets: await ctx.db.query("cloudAssets").collect(),
      revisions: await ctx.db.query("cloudRevisions").collect(),
      accounts: await ctx.db.query("cloudStorageAccounts").collect(),
    }));
    assets.load(
      tables.assets.map(
        ({ _id, _creationTime, hasCurrentRevision: _hasCurrentRevision, ...row }) => [
          `${row.userId}/${row.assetId}`,
          {
            ...row,
            currentRevisionId: row.currentRevisionId ?? null,
            derivedFromAssetId: row.derivedFromAssetId ?? null,
            createdAt: new Date(row.createdAt),
            updatedAt: new Date(row.updatedAt),
            deletedAt: date(row.deletedAt),
          },
        ],
      ),
    );
    revisions.load(
      tables.revisions.map(({ _id, _creationTime, ...row }) => [
        row.revisionId,
        {
          ...row,
          thumbnailKey: row.thumbnailKey ?? null,
          verifiedAt: date(row.verifiedAt),
          ticketExpiresAt: new Date(row.ticketExpiresAt),
          createdAt: new Date(row.createdAt),
          updatedAt: new Date(row.updatedAt),
        },
      ]),
    );
    accounts.load(
      tables.accounts.map((row) => [
        row.userId,
        {
          usedBytes: row.usedBytes,
          reservedBytes: row.reservedBytes,
          pendingUploads: row.pendingUploads,
        },
      ]),
    );
  }

  async function flush(): Promise<void> {
    while (pending.length > 0) await pending.shift()!();
  }

  const mirrored = <K extends keyof ICloudAssetRepository>(method: K): ICloudAssetRepository[K] =>
    (async (...args: unknown[]) => {
      await flush();
      try {
        const call = repository[method] as (...a: unknown[]) => Promise<unknown>;
        return await call.apply(repository, args);
      } finally {
        await refresh();
      }
    }) as ICloudAssetRepository[K];

  // Own properties: the race scenarios build a variant with `{ ...assets, someMethod }`.
  return {
    assets,
    revisions,
    accounts,
    reserve: mirrored("reserve"),
    findByIntentKey: mirrored("findByIntentKey"),
    findRevision: mirrored("findRevision"),
    findAsset: mirrored("findAsset"),
    extendTicket: mirrored("extendTicket"),
    markReady: mirrored("markReady"),
    release: mirrored("release"),
    beginDelete: mirrored("beginDelete"),
    finishDelete: mirrored("finishDelete"),
    setAutoUploadExcluded: mirrored("setAutoUploadExcluded"),
    listAssets: mirrored("listAssets"),
    usage: mirrored("usage"),
    reconcile: mirrored("reconcile"),
    listReservedExpiredBefore: mirrored("listReservedExpiredBefore"),
    listDeleting: mirrored("listDeleting"),
    findRevisionsByStorageKeys: mirrored("findRevisionsByStorageKeys"),
    listAccountsTouchedSince: mirrored("listAccountsTouchedSince"),
  };
}

export function makeConvexPurge() {
  return new ConvexCloudPurgeRepository(runCtx(emptyDeployment()));
}
