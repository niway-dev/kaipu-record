---
title: "Step 03: R2 storage, Convex repositories and crons"
description: "Convex backend plan (ephemeral): cloud assets on Convex with direct R2 transfers and scheduled cleanup."
sidebar:
  order: 3
---

**Branch:** `feat/cloud-storage`, on top of `feat/cloud-auth` · **Depends on:** step 02.

## Goal

Run the existing cloud use cases on Convex: reserve space, hand out a signed upload ticket, confirm, list,
download and delete, with cleanup jobs that finally run on a schedule. Nothing schedules them today.

Video bytes never pass through Convex. An HTTP action has 64 MiB of memory
([limits](https://docs.convex.dev/production/state/limits)) and a video can be 1 GB.

## Design

```text
httpAction (step 04) or cron
  └─ action: builds the adapters from ctx, calls the use case in packages/application
       ├─ ConvexCloudAssetRepository(ctx) → one internal query or mutation per method
       └─ createR2Storage(config)         → sign, HEAD, LIST, DELETE
```

- The use cases do not change. They take ports; this step writes two adapters.
- **Each repository method that writes is exactly one mutation.** `reserve` reads the account, checks the
  quota and writes the revision in one transaction. Splitting it lets two uploads pass the same check.
- Adapters are built per call from `ctx`. The module-level instances in
  `apps/server-hono/src/modules/cloud/cloud.router.ts` do not work on Convex.

## Files

- Create `apps/cloud/convex/cloud/{assets,purge,access,sweeps}.ts` (internal functions),
  `convex/lib/cloud-asset-repository.ts`, `convex/lib/cloud-purge-repository.ts`,
  `convex/lib/storage.ts`, and tests. Extend `convex/crons.ts` and `convex/lib/env.ts`.
- Change `packages/infra-storage/src/r2-storage.ts:21`: accept an `endpoint` instead of deriving it from
  `accountId`, and set `retries: 2` on `AwsClient`. Buckets with a jurisdiction use
  `https://<account>.eu.r2.cloudflarestorage.com`. Keep `accountId` working for `apps/server-hono`.

New variables: `R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`. All four unset means
"uploads unavailable", a normal state. Only some set is an error that names the missing ones.

## Exemplars

- Behaviour to reproduce: `packages/infra-db/src/repositories/cloud-asset.repository.ts` and the port in
  `packages/domain/src/repositories/cloud-asset.repository.ts`.
- Test oracle: `packages/application/src/cloud/cloud.test.ts` and `fakes.ts`.
- Convex and R2 together: Rumik `packages/convex-api/convex/lib/r2FileStorage.ts:80`, `convex/crons.ts`.

## Semantics that must not change

- A tombstoned asset or a repeated intent key throws `AssetConflictError`. A refused reservation writes
  nothing.
- Counters never go below zero. `markReady` moves the current-revision pointer only to a newer revision.
- `beginDelete` sets `autoUploadExcluded` and clears the pointer. `release` honours `ticketExpiredBy`.
- The list is a keyset over `createdAt` descending, then `assetId` descending. Use the index, not a scan.
- If signing fails after reserving, the use case releases the reservation. Keep that path tested.
- Limits stay: 1 GB per video, 25 MB per screenshot, 512,000 bytes per thumbnail, 3 pending uploads.
- Tickets last 5 minutes, downloads 10. Signed uploads include type, length, `if-none-match: *` and the
  SHA-256 checksum.
- The `uploadsEnabled` switch (`cloud_control`): a missing row means enabled.
- `hasAccess` requires a verified email, except when `EMAIL_PROVIDER=none`.

## Crons

| Job                          | Every  | Use case                   |
| ---------------------------- | ------ | -------------------------- |
| Release expired reservations | 15 min | `sweepExpiredReservations` |
| Retry pending deletes        | 15 min | `retryPendingDeletes`      |
| Purge deleted accounts       | hourly | `purgeAccountObjects`      |
| Remove orphan objects        | daily  | `sweepOrphanObjects`       |

Each run is bounded (100 rows, or one R2 list page) and schedules its own continuation when there is more.
Each is a clean no-op without R2. Each logs one line with counts. The orphan sweep must never delete an object
younger than the ticket window plus its 3-hour grace; reuse `ticket-window.ts`.

## Boundaries

- No HTTP routes here; step 04 adds them. Prove the path with `convex run` on internal functions.
- Do not change use-case signatures or the "capacity" type; step 04 does.
- Do not store bytes in Convex file storage. Do not add `@aws-sdk/*` or `@convex-dev/r2`.
- Never log a storage key, a signed URL or a title.

## Verification

```bash
bun run --filter @kaipu/cloud test
bun run --filter @kaipu/application test      # unchanged and green
bun run --filter @kaipu/infra-storage test
bun run verify
```

Tests: run the scenarios of `cloud.test.ts` against the Convex repository with `convex-test`, sharing the
scenario table when that is simple. Add two concurrent reservations that together exceed the quota (exactly
one wins), a sweep larger than one batch, and each cron without R2.

## Evidence

Test output, and one real cycle against the test bucket: reserve, `PUT`, confirm, `HEAD`, download, delete,
then an expired reservation cleaned by the cron. Redact keys and signatures.
