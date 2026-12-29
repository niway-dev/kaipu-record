---
title: "Step 03: Storage port and cloud assets on Convex"
description: "Convex backend plan (draft, ephemeral): step-03-storage-and-cloud-assets."
---

Repo: ~/Documents/Workspace/Personal/kaipu-record-monorepo. Reference: ~/Documents/Workspace/Personal/rumik-workspace. Depends on step 02. Read `commander.md` Decisions.

## Goal

Port the cloud upload/confirm/cancel/list/get/download/delete lifecycle, quotas and the four cleanup jobs to Convex, over a pluggable S3-compatible storage adapter.

## Files

- `packages/convex-api/convex/lib/fileStorage.ts` (port: createUploadTicket, createDownloadUrl, head, delete, listKeys), `lib/s3FileStorage.ts` (endpoint, region, bucket, keys from env; R2 is just an endpoint), `convex/cloud.ts` (thin public/internal functions), `convex/model/cloud/*.ts`, `convex/crons.ts`.
- Tests: `packages/convex-api/tests/cloud*.test.ts`, `tests/s3FileStorage.test.ts`.
- Living doc: `features/storage-adapters.md`; update `features/cloud-transfers.md` (server side) and `features/plans.md` if gating changes.

## Requirements

- Same semantics as `packages/infra-storage/src/r2-storage.ts:39-158`: single presigned PUT signing content-type, content-length, `if-none-match: *`, `x-amz-checksum-sha256`; 5-min ticket; 10-min download URL. Sign with `AwsV4Signer` (no fetch) so intent creation is a mutation.
- Use cases: reuse the logic in `packages/application/src/cloud/*` (create-upload-intent order of checks `:54-61`, confirm-upload `:31-60`). Quota reservation becomes one mutation (Convex transactions are serializable). confirm/delete/sweeps that call storage are actions calling internal mutations.
- Limits and plans from `packages/domain/src/constants/cloud-limits.ts` and `plans.ts`; enforcement only when `STORAGE_QUOTA_ENFORCED=true` / `PLANS_ENFORCED=true`; verified-email gate skipped when `EMAIL_PROVIDER=none`.
- Key layout unchanged: `{videos|img}/<kaipuUserId>/<assetId>/<revisionId>.<ext>` (`packages/domain/src/schemas/cloud-asset.ts:151-175`).
- `cloud_control.uploadsEnabled` honoured. Add a `maintenance` flag that makes every write return 503 (used at cutover).
- Crons: sweepExpiredReservations, retryPendingDeletes, purgeAccountObjects, sweepOrphanObjects (orphan sweep only with one bucket per deployment; document it).

## Exemplars

- `~/Documents/Workspace/Personal/rumik-workspace/packages/convex-api/convex/lib/fileStorage.ts:63-98`, `~/Documents/Workspace/Personal/rumik-workspace/packages/convex-api/convex/lib/r2FileStorage.ts:80-135`, `~/Documents/Workspace/Personal/rumik-workspace/packages/convex-api/tests/r2Attachments.test.ts:24-86` (in-memory bucket over stubbed fetch).
- Kaipu error mapping: `apps/server-hono/src/modules/cloud/errors.ts`.

## Boundaries

No HTTP routes (step 06). No Convex `_storage` adapter. Do not touch apps/.

## Verification

`bun run --filter @kaipu/convex-api test`: port every case in `packages/application/src/cloud/*.test.ts` and the abuse cases in `apps/server-hono/src/contract/upload-abuse.contract.test.ts:43-72`; concurrent reservations never exceed quota; crons release/delete/purge. `bun run verify` green. Evidence: output with counts.
