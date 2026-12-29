---
title: Cloud transfers
description: The desktop's manual cloud upload queue in main — a persistent per-account store, one upload lane, retries, cancellation and item holds behind the cloud-uploads flag.
lastVerified: 2026-12-28
paths:
  - apps/kaipu-record/src/main/cloud/transfers/transfer-store.ts
  - apps/kaipu-record/src/main/cloud/transfers/transfer-queue.ts
  - apps/kaipu-record/src/main/cloud/transfers/cloud-assets-client.ts
  - apps/kaipu-record/src/main/cloud/transfers/upload-runner.ts
  - apps/kaipu-record/src/main/cloud/transfers/transfer-service.ts
  - apps/kaipu-record/src/main/cloud/transfers/index.ts
  - apps/kaipu-record/src/main/cloud/transfers/holds.ts
  - apps/kaipu-record/src/main/cloud/transfers/flag.ts
  - apps/kaipu-record/src/main/library/compose-library.ts
  - apps/kaipu-record/src/shared/types/cloud-transfers.ts
  - apps/server-hono/src/modules/cloud/errors.ts
---

## What it does

A verified signed-in user queues a local recording or screenshot for upload without changing
the source file. Main owns the queue, runner and catalog refresh; later steps add download,
the transfers panel and Sweep on the same contract.

## How it works

1. `transfer-store.ts` writes `userData/cloud-transfers/<userId>.json` atomically (version 1).
   Unreadable files stay untouched and start empty (`transfers.store.unreadable`, no path/error).
   A blocked store refuses enqueue (`store-unavailable`); enqueue and intent-key saves are strict
   checkpoints, and a provisional enqueue is unschedulable and omitted from other saves until it
   succeeds. Bytes done is memory-only; persisted `attempts` is non-negative.
2. Reload: `preparing`, `uploading`, `verifying` and `downloading` become `interrupted`
   (Retry/Cancel); `queued` stays queued; `cancelling` stays `cancelling` and its server cancel
   is retried on start; `failed`, `paused-offline` and `paused-auth` survive.
3. `transfer-queue.ts` is pure: one upload lane and one download lane in parallel, FIFO inside a
   lane. Retryable failures wait 2 s, 8 s and 30 s (±20 % jitter, three automatic retries), then
   fail. Offline pauses in-flight items without spending an attempt. A 401 moves waiting/running
   items of the account to `paused-auth` but leaves `cancelling` and `interrupted` alone.
4. `upload-runner.ts` verifies workspace availability/identity (unavailable/unverified fails
   retryably), resolves the item from `assetId` per attempt (never a stored path): stat,
   per-kind cap (1 GB video / 25 MB screenshot), sha256, optional recording thumbnail
   (`.kaipu/<id>.jpg`, ≤ 512 KB), then the `/me/storage` pre-check (`size + thumb ≤
availableBytes`, `cloudUploads`, `uploadsEnabled`) before any intent. `intentKey` is strictly
   checkpointed before every `createUploadIntent`; `status: "ready"` is success.
5. Media streams to the ticket URL through a counting transform with Node `fetch` (`duplex:
"half"`) and ticket headers verbatim, then the thumbnail. A progress watchdog aborts a PUT with no
   sent-byte progress (default 30 s); response wait (default 120 s) and thumbnail PUT are bounded.
   A stall is retryable, never a cancel or offline pause; the source stream is always destroyed.
   A 403 renews the ticket with the same `intentKey`; any other non-2xx PUT fails the attempt (R2
   answers 502 for an oversized body). Confirm follows; a retry confirms first: `missing`
   re-requests a ticket with the same key, `thumbnail` renews the ticket and uploads only the
   thumbnail; confirm 404 or `intent-expired` mints a new key.
6. Cancel waits for a pending `createUploadIntent`, then cancels its late revision; after a
   revision it aborts the PUT, shows `cancelling`, calls `cancelUpload` and removes on the answer
   (404 counts as gone). A failed cancel stays `cancelling` and retries; it never becomes
   `paused-auth`, `interrupted` or an upload. `clearFinished` releases reservations and re-checks.
7. Uploads hold the item: Trash skips, move refuses and rename keeps its file name with
   `uploading`; "Check and fix files" passes the same predicate. Failed records release the hold.
   The hold matches the asset id (not a reused local id), active account only, empty while off.
8. A 401 pauses the account queue; signing out keeps the file and the same account resumes.
   Account B reads only its own file. In a synced workspace an evicted media file fails
   `evicted` and an evicted thumbnail is skipped, so no hidden download starts.
9. IPC: `transfers:subscribe`, `transfers:enqueue-upload` (workspace-stamped), `transfers:cancel`,
   `transfers:retry`, `transfers:retry-all-pending`, `transfers:clear-finished` and the
   `transfers:changed` safety broadcast. `enqueueUpload` and Retry run under the item lock,
   resolve and validate source and asset identity there (current id after a rename), and re-check
   duplicate, account and flag before adding or requeueing, so Trash/move/rename serialise against
   the hold. GIFs, unreadable sidecars, evicted items, Local-only mode and a blocked store are
   typed refusals. No token, signed URL, object key or path crosses IPC or disk.
10. A successful upload refreshes the catalog so the item reads Local and cloud;
    `compose-library.ts` fills `LibraryItem.transfer` from the queue.

## Modes & flags

- `cloud-uploads` is a release flag, off by default on every OS; the renderer reports PostHog, a
  dev pin wins, Admin mode elevates it. While off no state is loaded, mutated, persisted or
  emitted for account/online changes; the queue does not start, a run is aborted and requeued,
  and transfer IPC refuses (`flag-off`). See [analytics and flags](/desktop/analytics-and-flags/).
- Uploads are refused while the workspace's effective `uploadMode` is `local-only` (resolved
  after reading the workspace folder). Automatic upload, share links, new revisions and
  resumable uploads are not built.

## Contracts

- The source file's sha256 is unchanged after cancel, failure or restart; a restart reloads in
  flight work as `interrupted` with no silent resume.
- At most one upload runs per account; further items queue. A cancel never comes back as an
  upload through 401, sign-out or a crash mid-cancel. A retryable failure never reserves twice
  (same `intentKey`), and two Macs uploading the same item treat `ready` as success.
- Server errors are typed: `errors.ts` maps `UploadIntentExpiredError` and `AssetConflictError`
  to oRPC `CONFLICT` with `data.kind`; the client reads that payload, never a message regex.
- Secrets (token, ticket URL/headers, storage keys, paths) stay in main; logs carry only fixed
  messages and error names, never raw errors or paths.
- The queue never writes, moves or deletes a source file, and never deletes an account's store
  file on sign-out or on an unknown version.

## Decisions

- **The queue lives in main, per account, in versioned JSON:** survives a disconnected drive and
  switch; account B never reads A's file. _Rejected:_ renderer state/one shared file; _Reopen when:_ sync across devices.
- **Cancel is durable and never resurrects an upload:** a server cancel is removed; a failed one
  stays `cancelling` and retries only cancelling. _Rejected:_ mapping a failed cancel to `failed`
  or `paused-auth`. _Reopen when:_ the server exposes cancel state the client can reconcile.
- **An upload holds its item; failed uploads do not:** moving/renaming mid-upload breaks the PUT;
  a failed upload is user-actionable history. _Rejected:_ Trash/move/rename silently cancelling.
  _Reopen when:_ users need one-step move-and-cancel.
- **Ready from an intent is success:** two Macs uploading one capture must not fail the second.
  _Rejected:_ treating it as a conflict. _Reopen when:_ per-asset ownership exists.
- **The 1 GB streaming PUT spike on shipped Electron was not run** on this Linux builder; tests
  use a fake `fetch`, so real HTTP streaming and memory are unmeasured. Run it on macOS before
  opening uploads.

## Owner checklist before turning Cloud on

1. Merge and deploy step 1 (server jobs); close uploads first with `bun run cloud:uploads off`
   against production (no row means on).
2. Confirm production has the `cloud_*` tables and `R2_*` points to the private bucket.
3. Receive a real verification email; Cloud needs a verified address.
4. Add the Cloudflare rate limiting rules; see `cloud.sweep` in Workers logs.
5. Turn on `cloud-uploads`, upload one recording and see used space grow, then `library-sweep`.
