---
title: Cloud transfers
description: The desktop's manual cloud upload queue in the main process — a persistent per-account store, one upload lane, retries and item holds, all behind the cloud-uploads flag.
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
---

## What it does

A verified signed-in user can queue a local recording or screenshot for upload without ever
losing or changing the source file. Main owns the queue, the upload runner and the catalog
refresh; the renderer only observes and sends commands. Download, the transfers panel and Sweep
consume the same contract in later steps.

## How it works

1. `transfer-store.ts` writes `userData/cloud-transfers/<userId>.json` atomically (temp +
   rename, version 1). An unreadable file or unknown version is kept untouched and that account
   starts empty (`transfers.store.unreadable`). Bytes done is never persisted mid-flight.
2. Reload: `preparing`, `uploading`, `verifying`, `downloading` and `cancelling` become
   `interrupted` (Retry/Cancel); `queued` stays queued; `failed`, `paused-offline` and
   `paused-auth` survive as they are.
3. `transfer-queue.ts` is pure: one upload lane and one download lane in parallel, FIFO inside a
   lane, one item active per lane. Retryable failures go back to queued after 2 s, 8 s and 30 s
   (±20 % jitter, three automatic retries); then failed. Offline pauses in-flight items with no
   attempt spent and a 401 moves every non-failed item of the account to `paused-auth`.
4. `upload-runner.ts` resolves the item from its `assetId` at the start of every attempt (never a
   stored path): stat, per-kind cap (1 GB video / 25 MB screenshot), sha256, optional recording
   thumbnail (`.kaipu/<id>.jpg`, ≤ 512 KB), pre-check against `/me/storage` (`size + thumb ≤
availableBytes`, `cloudUploads`, `uploadsEnabled`) before any intent. `intentKey` is persisted
   before `createUploadIntent`; `status: "ready"` is success (another Mac already uploaded it).
5. The media streams to the ticket URL with a counting transform and Node `fetch` (`duplex:
"half"`), ticket headers verbatim, then the thumbnail. A 403 renews the ticket with the same
   `intentKey`; any other non-2xx PUT is a failed attempt (R2 answers 502 for an oversized body).
   Confirm follows; a retry confirms first, and only a `missing` verification asks for a new
   ticket with the same key. `intent-expired` mints a new key.
6. Cancel before an intent drops the record; after a revision exists it aborts the PUT, shows
   `cancelling`, calls `cancelUpload` and removes the record when the server answers. A 404 is
   treated as already gone. The source is never written, moved or deleted.
7. Uploads hold the item: Trash, move and rename refuse with `uploading` while an upload of the
   item is in the queue; cancelling the upload releases the hold. The hold lives only in the
   active account.
8. A 401 pauses the whole account queue (`paused-auth`); signing out pauses and keeps the file,
   and the same account signing back in resumes. Account B loads only its own file. In a synced
   workspace an evicted media file fails with `evicted` and an evicted thumbnail is skipped, so
   no hidden download starts.
9. IPC: `transfers:subscribe`, `transfers:enqueue-upload` (workspace-stamped), `transfers:cancel`,
   `transfers:retry`, `transfers:retry-all-pending`, `transfers:clear-finished` and the
   `transfers:changed` broadcast (`TransferView[]`). `enqueueUpload` returns the transfer id and
   cancel/retry accept it. GIFs, unreadable sidecars, evicted items and a Local-only mode are
   typed refusals. No token, signed URL, object key or file path crosses IPC or the persisted file.
10. After a successful upload the catalog refreshes so the item reads Local and cloud;
    `compose-library.ts` fills `LibraryItem.transfer` from the queue.

## Modes & flags

- `cloud-uploads` is a release flag, off by default on every OS. The renderer resolves it and
  reports it to main; while off the queue never starts and every transfer IPC refuses
  (`flag-off`). A dev pin wins; Admin mode elevates it. See
  [analytics and flags](/desktop/analytics-and-flags/).
- Uploads are refused while the workspace's effective `uploadMode` is `local-only`. Automatic
  upload, share links, new revisions and resumable uploads are not built.

## Contracts

- The source file's sha256 is unchanged after a cancel, a failure or a restart; a restart during
  an upload reloads as `interrupted` with no silent resume.
- At most one upload runs per account; further items queue. A retryable failure never reserves
  twice (same `intentKey`), and two Macs uploading the same item treat `ready` as success.
- Secrets (token, ticket URL/headers, storage keys, absolute paths) stay in main and are never
  logged or sent to the renderer.
- The queue never writes, moves or deletes a source file, and never deletes an account's store
  file on sign-out or on an unknown version.

## Decisions

- **The queue lives in main, per account, in plain versioned JSON:** survives a disconnected
  drive and workspace switch, and keeps account B from ever reading A's file. _Rejected:_
  renderer state or a single shared file. _Reopen when:_ the queue needs sync across devices.
- **Cancel before an intent drops the item, after a revision it calls `cancelUpload` and waits:**
  releasing the reservation is what returns quota. _Rejected:_ optimistic removal without the
  server answer. _Reopen when:_ cancel can be deferred safely client-side.
- **An upload holds its item and Trash, move and rename answer `uploading`:** moving or renaming
  a file mid-upload would break the running PUT and the restart resolution. _Rejected:_ letting
  the action cancel the upload silently. _Reopen when:_ users need one-step move and cancel.
- **Ready from an intent is success:** two Macs uploading the same capture must not fail the
  second one. _Rejected:_ treating it as a conflict. _Reopen when:_ per-asset ownership exists.

## Gotchas

- The 1 GB streaming PUT spike on the shipped Electron version was **not run** on the Linux
  builder (Electron is not started there). Unit tests cover the runner with a fake `fetch`; no
  real HTTP streaming or memory measurement was executed. Run the spike on macOS before opening
  uploads.
- A `cancelling` record reloads as `interrupted` because the server may still hold the
  reservation.
- A 403 on the thumbnail renews the ticket and retries only the thumbnail; re-PUTting the media
  would hit `if-none-match: *` (412).
- `transfer-store` refuses to save over a file it could not parse or whose version is newer.

## Owner checklist before turning Cloud on

1. Merge and deploy step 1 (server jobs); close uploads first with `bun run cloud:uploads off`
   against production (no row means on).
2. Confirm the production database has the `cloud_*` tables and the release `R2_*` secrets point
   to the private bucket (not verified by the desktop steps).
3. Receive a real verification email; Cloud needs a verified address.
4. Add the Cloudflare rate limiting rules; see `cloud.sweep` in Workers logs.
5. Turn on `cloud-uploads` for yourself, upload one recording and see used space grow, then turn
   on `library-sweep`.
