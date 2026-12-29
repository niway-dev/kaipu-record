---
title: Cloud transfers
description: The desktop's manual cloud transfer queue in main — a persistent per-account store, parallel upload and download lanes, safe downloads, retries, cancellation and item holds behind the cloud-uploads flag.
lastVerified: 2026-12-28
paths:
  - apps/kaipu-record/src/main/cloud/transfers/transfer-store.ts
  - apps/kaipu-record/src/main/cloud/transfers/transfer-queue.ts
  - apps/kaipu-record/src/main/cloud/transfers/cloud-assets-client.ts
  - apps/kaipu-record/src/main/cloud/transfers/upload-runner.ts
  - apps/kaipu-record/src/main/cloud/transfers/download-runner.ts
  - apps/kaipu-record/src/main/cloud/transfers/download-source-port.ts
  - apps/kaipu-record/src/main/cloud/transfers/transfer-service.ts
  - apps/kaipu-record/src/main/cloud/transfers/index.ts
  - apps/kaipu-record/src/main/cloud/transfers/holds.ts
  - apps/kaipu-record/src/main/cloud/transfers/flag.ts
  - apps/kaipu-record/src/main/library/compose-library.ts
  - apps/kaipu-record/src/shared/types/cloud-transfers.ts
  - apps/server-hono/src/modules/cloud/errors.ts
---

## What it does

A verified signed-in user queues a local recording or screenshot for upload, or a cloud-only item
for download into the current workspace, without changing any source file. Main owns the queue,
runners and catalog refresh; the panel, mode picker and Sweep sit on the same contract.

## How it works

1. `transfer-store.ts` writes `userData/cloud-transfers/<userId>.json` atomically (version 1).
   Unreadable files stay untouched and start empty (`transfers.store.unreadable`, no path/error).
   A blocked store refuses enqueue (`store-unavailable`); enqueue and intent-key saves are strict
   checkpoints; a provisional enqueue is unschedulable and omitted from other saves until it
   succeeds. Bytes done is memory-only; persisted `attempts` is non-negative.
2. Reload: `preparing`, `uploading`, `verifying` and `downloading` become `interrupted`
   (Retry/Cancel) and a download's stale `.part` is removed; `queued` stays queued; `cancelling`
   retries its server cancel on start; `failed`, `paused-offline` and `paused-auth` survive.
3. `transfer-queue.ts` is pure: one upload lane and one download lane run in parallel, FIFO inside
   a lane. Retryable failures wait 2 s, 8 s and 30 s (±20 % jitter, three automatic retries), then
   fail. Offline pauses in-flight items without spending an attempt. A 401 moves waiting/running
   items of the account to `paused-auth`, leaving `cancelling`/`interrupted`. A failed download does
   not block a new download of the same asset; failed upload history stays until cleared.
4. `upload-runner.ts` resolves the item from `assetId` per attempt (never a stored path): stat,
   per-kind cap (1 GB video / 25 MB screenshot), sha256, optional recording thumbnail
   (`.kaipu/<id>.jpg`, ≤ 512 KB), then the `/me/storage` pre-check before any intent. `intentKey`
   is strictly checkpointed before `createUploadIntent`; `status: "ready"` is success.
5. Media streams to the ticket URL through a counting transform with Node `fetch`
   (`duplex: "half"`) and ticket headers verbatim, then the thumbnail. Progress/response watchdogs
   abort silent PUTs (30 s) and bound waits (120 s); a stall is retryable. A 403 renews the ticket
   with the same `intentKey`; other non-2xx PUT fails. Retry confirms first: `missing` re-requests,
   `thumbnail` renews only the thumbnail, 404/`intent-expired` mints a new key.
6. Download is offered only for a cloud-only catalog item when the vault is available; a trashed item (including a `deletePending` tombstone) is refused with `in-trash` and only a restorable entry carries its id. `download-runner.ts` checks `statfs` (free ≥ size + 50 MB, else `disk-full`) before bytes; streams to `<staging>/<transferId>.part` (outside a synced vault, else `.kaipu/tmp`), renews a 403 URL, aborts when bytes exceed the size, verifies size and sha256 against the fresh asset returned with the download URL (`integrity` on mismatch), uses the same stall/response bounds as upload, reports write failures such as ENOSPC as `disk-full`, and only then calls `LibraryVault.materialiseFromCloud` under the names lock: sidecar first, `assetId` re-checked not already local, free ` (2)` stem, `placeByRename` without overwriting. Cancel or failure deletes `.part`; a stale `.part` is removed on reload.
7. Cancel waits for a pending `createUploadIntent`, aborts a PUT or GET, shows `cancelling`, calls `cancelUpload` and removes on the answer (404 counts as gone). A failed cancel stays `cancelling` and retries; it never becomes `paused-auth`, `interrupted` or an upload. While the flag is off an explicit cancel removes held queued uploads for the signed-in account and persists the removal, without emitting.
8. Uploads hold the item: Trash cancels the upload only after every refusing check has passed
   (skipping `uploading` if cancel fails); move refuses and rename keeps its name with `uploading`;
   "Check and fix files" shares the predicate. Failed records release the hold; active account
   only, empty while off.
9. A 401 pauses the account queue; signing out keeps the file and the same account resumes. Account
   B reads only its own file. An evicted media file fails uploads `evicted`; no hidden download
   starts. Downloads and catalog browsing are never gated by `uploadMode`.
10. IPC: `transfers:subscribe`, `transfers:enqueue-upload` and `transfers:enqueue-download`
    (workspace-stamped), `transfers:cancel`, `transfers:retry`, `transfers:retry-all-pending`,
    `transfers:clear-finished` and the `transfers:changed` safety broadcast. `enqueueUpload` and
    Retry run under the item lock; duplicate, account and flag are re-checked. No token, signed
    URL, object key or path crosses IPC or disk.
11. A successful upload refreshes the catalog; a successful download places the local item with
    the fresh `assetId`; `compose-library.ts` fills `LibraryItem.transfer` from the queue.

## Modes & flags

- `cloud-uploads` is a release flag, off by default on every OS; the renderer reports PostHog, a
  dev pin wins, Admin mode elevates it. While off no state is loaded, mutated, persisted or emitted
  for account/online changes; the queue does not start, a run is aborted and requeued, and
  enqueue refuses (`flag-off`). See [analytics and flags](/desktop/analytics-and-flags/).
- Uploads are refused while the workspace's effective `uploadMode` is `local-only`. Automatic
  upload, share links, new revisions and resumable uploads are not built.

## Contracts

- The source file's sha256 is unchanged after cancel, failure or restart; a download never places a
  final file before verification, never overwrites and leaves no `.part` after failure.
- At most one upload and one download run per account; further items queue. A cancel never comes
  back as an upload through 401, sign-out or a crash mid-cancel. A retryable failure never reserves
  twice (same `intentKey`); two Macs uploading the same item treat `ready` as success.
- A cloud-only item in Trash is refused for download (`in-trash`, with the entry id only when
  restorable); restore brings the catalog entry back without a network call (see
  [library Trash](/features/library-trash/)).
- Server errors are typed: `errors.ts` maps `UploadIntentExpiredError` and `AssetConflictError` to
  oRPC `CONFLICT` with `data.kind`; the client reads that payload, never a message regex.
- Secrets (token, ticket URL/headers, storage keys, paths) stay in main; logs carry only fixed
  messages and error names, never raw errors or paths.
- The queue never writes, moves or deletes a source file, and never deletes an account's store file
  on sign-out or on an unknown version.

## Decisions

- **The queue lives in main, per account, in versioned JSON:** survives a disconnected drive and switch; account B never reads A's file. _Rejected:_ renderer state/one shared file; _Reopen when:_ sync across devices.
- **Download is refused for a trashed or pending-delete asset and offers Restore only when restorable:** the local item waits in Trash while its cloud copy is hidden. _Rejected:_ downloading beside the Trash entry. _Reopen when:_ the UI merges download and restore into one action.
- **Downloads verify against the fresh asset from the download URL, not the cache:** the cache may lag a server revision; the URL response names the bytes actually served. _Rejected:_ trusting cached metadata alone. _Reopen when:_ the server guarantees cached catalog equality.
- **Cancel is durable and never resurrects an upload:** a server cancel is removed; a failed one stays `cancelling` and retries only cancelling. _Rejected:_ mapping a failed cancel to `failed` or `paused-auth`. _Reopen when:_ the server exposes cancel state the client can reconcile.
- **An upload holds its item; failed uploads do not:** moving/renaming mid-upload breaks the PUT; Trash cancels after its other checks and skips if cancel fails. _Rejected:_ Trash/move/rename silently cancelling. _Reopen when:_ users need one-step move-and-cancel.
- **Ready from an intent is success:** two Macs uploading one capture must not fail the second. _Rejected:_ treating it as a conflict. _Reopen when:_ per-asset ownership exists.
- **The 1 GB streaming PUT spike on shipped Electron was not run** on this Linux builder; tests use a fake `fetch`, so real HTTP streaming and memory are unmeasured. Run it on macOS before opening uploads.

## Owner checklist before turning Cloud on

1. Merge and deploy step 1 (server jobs); close uploads first with `bun run cloud:uploads off` against production (no row means on).
2. Confirm production has the `cloud_*` tables and `R2_*` points to the private bucket.
3. Receive a real verification email; Cloud needs a verified address.
4. Add the Cloudflare rate limiting rules; see `cloud.sweep` in Workers logs.
5. Turn on `cloud-uploads`, upload one recording and see used space grow, then `library-sweep`.
