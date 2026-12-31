---
title: Cloud transfers
description: The desktop's manual cloud transfer queue and its Library UI — persistent store, parallel upload and download lanes, safe downloads, retries, cancellation, item holds, transfer panel, quota bar and mode rules behind cloud-uploads.
lastVerified: 2026-12-30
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
  - apps/kaipu-record/src/shared/cloud-transfers-selectors.ts
  - apps/kaipu-record/src/renderer/src/features/transfers/use-cloud-transfers.ts
  - apps/kaipu-record/src/renderer/src/features/transfers/transfers-panel.tsx
  - apps/kaipu-record/src/renderer/src/features/transfers/quota-bar.tsx
  - apps/kaipu-record/src/renderer/src/features/library/components/storage-meta.tsx
  - packages/api-contract/src/cloud-errors.ts
---

## What it does

A verified signed-in user uploads a recording or screenshot by hand, follows, cancels, retries
and downloads from the Library, without changing any source file. Main owns the queue, runners
and catalog refresh; the panel, mode picker, quota bar and Sweep sit on the same contract.
Everything added for the UI is behind `cloud-uploads`; with it off the app looks exactly as
before.

## How it works

1. `transfer-store.ts` writes `cloud-transfers/<userId>.json` in the active [server's folder](/features/server-profiles/) atomically (version 1); unreadable files stay untouched and start empty (`transfers.store.unreadable`, no path/error). A blocked store refuses enqueue (`store-unavailable`); enqueue and intent-key saves are strict checkpoints; a provisional enqueue is unschedulable and omitted from other saves until it succeeds. Bytes done is memory-only; persisted `attempts` is non-negative.
2. Reload: `preparing`, `uploading`, `verifying` and `downloading` become `interrupted` (Retry/Cancel) and a download's stale `.part` is removed; `queued` stays queued; `cancelling` retries its server cancel on start; `failed`, `paused-offline` and `paused-auth` survive.
3. `transfer-queue.ts` is pure: one upload lane and one download lane run in parallel, FIFO inside a lane. Retryable failures wait 2 s, 8 s and 30 s (±20 % jitter, three automatic retries), then fail. Offline pauses in-flight items without spending an attempt. A 401 moves waiting/running items of the account to `paused-auth`, leaving `cancelling`/`interrupted`. A failed download does not block a new download of the same asset; failed upload history stays until cleared.
4. `upload-runner.ts` resolves the item from `assetId` per attempt (never a stored path): stat, per-kind cap (1 GB video / 25 MB screenshot), sha256, optional recording thumbnail (`.kaipu/<id>.jpg`, ≤ 512 KB), then the `/me/storage` pre-check before any intent. `intentKey` is strictly checkpointed before `createUploadIntent`; `status: "ready"` is success.
5. Media streams to the ticket URL through a counting transform with Node `fetch` (`duplex: "half"`) and ticket headers verbatim, then the thumbnail. Watchdogs abort silent PUTs (30 s) and bound waits (120 s); a stall is retryable. A 403 renews the ticket with the same `intentKey`; other non-2xx PUT fails. Retry confirms first: `missing` re-requests, `thumbnail` renews only the thumbnail, 404/`intent-expired` mints a new key.
6. Download is offered only for a cloud-only catalog item when the vault is available; a trashed item (including a `deletePending` tombstone) is refused with `in-trash` and only a restorable entry carries its id. `download-runner.ts` checks `statfs` (free ≥ size + 50 MB, else `disk-full`) before bytes; streams to `<staging>/<transferId>.part` (outside a synced vault, else `.kaipu/tmp`), renews a 403 URL, aborts when bytes exceed the size, verifies size and sha256 against the fresh asset returned with the download URL (`integrity` on mismatch), reports write failures such as ENOSPC as `disk-full`, and only then calls `LibraryVault.materialiseFromCloud` under the names lock: sidecar first, `assetId` re-checked not already local, free ` (2)` stem, `placeByRename` without overwriting. Cancel or failure deletes `.part`; a stale `.part` is removed on reload.
7. Cancel waits for a pending `createUploadIntent`, aborts a PUT or GET, shows `cancelling`, calls `cancelUpload` and removes on the answer (404 counts as gone). A failed cancel stays `cancelling` and retries; it never becomes `paused-auth`, `interrupted` or an upload. While the flag is off an explicit cancel removes held queued uploads for the signed-in account and persists the removal, without emitting.
8. Uploads hold the item: Trash cancels the upload only after every refusing check has passed (skipping `uploading` if cancel fails); move refuses and rename keeps its name with `uploading`; "Check and fix files" shares the predicate. Failed records release the hold; active account only, empty while off.
9. A 401 pauses the account queue; signing out keeps the file and the same account resumes. Account B reads only its own file. An evicted media file fails uploads `evicted`; no hidden download starts. Downloads and catalog browsing are never gated by `uploadMode`.
10. IPC: `transfers:subscribe`, `transfers:enqueue-upload` and `transfers:enqueue-download` (workspace-stamped), `transfers:cancel`, `transfers:retry`, `transfers:retry-all-pending`, `transfers:clear-finished` and the `transfers:changed` safety broadcast. `enqueueUpload` and Retry run under the item lock; duplicate, account and flag are re-checked. No token, signed URL, object key or path crosses IPC or disk.
11. A successful upload refreshes the catalog and notifies `onUploadCompleted` with whether the reserve response proved a new asset (`currentRevisionId === null`); Sweep undo deletes only proven copies from its own finished uploads. A successful download places the local item with the fresh `assetId`; `compose-library.ts` fills `LibraryItem.transfer` from the queue.
12. `shared/cloud-transfers-selectors.ts` holds the pure selectors shared with Sweep: `cloudReadiness` (`flag-off`, `signed-out`, `email-unverified`, `local-only`, `uploads-paused`, `not-available`, `unknown`, `ready`) and `uploadFit` (`fits`, `too-big` by per-kind cap, `over-quota` with the missing bytes, `unknown`).
13. The Library header shows a compact quota bar for a signed-in verified account: the bar at every level, a subtle notice from 75 % committed, a prominent one from 90 %; loading, stale, error, session-expired, not-available and uploads-paused render without zeros or toasts. Beside it the Transfers button carries the active + failed count.
14. `TransfersPanel` is non-modal from that button: per item title, kind, state copy, the controls allowed for its state, real percentage only when bytes are known (indeterminate for preparing and verifying), Retry pending transfers and Clear finished.
15. Cards and rows keep the location label and add the active transfer as a second line; the detail page offers Upload, Download, Cancel or Retry as applicable and "Local changes not in cloud" for `local-changes`. Manual offers Upload in rows and detail; Local only hides row Upload and its "Upload to cloud…" opens a dialog to switch this workspace to Manual; Download works in every mode. Automatic stays visible but disabled "Coming soon"; a saved Automatic behaves as Manual with a note and is not rewritten.
16. `features/storage-cloud/dev-storage-simulator.ts` adds 75 %/90 % capacity and every transfer state for DEV builds only.

## Modes & flags

- `cloud-uploads` is a release flag, off by default on every OS; the renderer reports PostHog, a dev pin wins, Admin mode elevates it. While off no state is loaded, mutated, persisted or emitted for account/online changes; the queue does not start, a run is aborted and requeued, enqueue refuses (`flag-off`), and every new Library or mode-picker surface is unchanged. See [analytics and flags](/desktop/analytics-and-flags/).
- On a server a person added, its discovery document decides instead of the flag ([server profiles](/features/server-profiles/)).
- Uploads are refused while the workspace's effective `uploadMode` is `local-only`. Automatic upload, share links, new revisions and resumable uploads are not built.

## Contracts

- The source file's sha256 is unchanged after cancel, failure or restart; a download never places a final file before verification, never overwrites and leaves no `.part` after failure.
- At most one upload and one download run per account; further items queue. A cancel never comes back as an upload through 401, sign-out or a crash mid-cancel. A retryable failure never reserves twice (same `intentKey`); two Macs uploading the same item treat `ready` as success.
- A cloud-only item in Trash is refused for download (`in-trash`, with the entry id only when restorable); restore brings the catalog entry back without a network call (see [library Trash](/features/library-trash/)).
- Server errors are typed: `cloud-errors.ts` in `@kaipu/api-contract` maps `UploadIntentExpiredError` and `AssetConflictError` to oRPC `CONFLICT` with `data.kind`; the client reads that payload, never a message regex. A quota failure renders "Free up {missing} to continue" from the server's `missingBytes` (Spanish "Capacidad insuficiente. Borra archivos o cambia de plan").
- Quota failures never render zeros; the quota bar has its own loading, stale, error, session-expired, not-available and uploads-paused states.
- Secrets (token, ticket URL/headers, storage keys, paths) stay in main; logs carry only fixed messages and error names, never raw errors or paths.
- The queue never writes, moves or deletes a source file, and never deletes an account's store file on sign-out or on an unknown version.

## Decisions

- **The queue lives in main, per account, in versioned JSON:** survives a disconnected drive and switch; account B never reads A's file. _Rejected:_ renderer state/one shared file; _Reopen when:_ sync across devices.
- **Download is refused for a trashed or pending-delete asset and offers Restore only when restorable:** the local item waits in Trash while its cloud copy is hidden. _Rejected:_ downloading beside the Trash entry. _Reopen when:_ the UI merges download and restore into one action.
- **Downloads verify against the fresh asset from the download URL, not the cache:** the cache may lag a server revision; the URL response names the bytes actually served. _Rejected:_ trusting cached metadata alone. _Reopen when:_ the server guarantees cached catalog equality.
- **Cancel is durable and never resurrects an upload:** a server cancel is removed; a failed one stays `cancelling` and retries only cancelling. _Rejected:_ mapping a failed cancel to `failed` or `paused-auth`. _Reopen when:_ the server exposes cancel state the client can reconcile.
- **An upload holds its item; failed uploads do not:** moving/renaming mid-upload breaks the PUT; Trash cancels after its other checks and skips if cancel fails. _Rejected:_ Trash/move/rename silently cancelling. _Reopen when:_ users need one-step move-and-cancel.
- **Ready from an intent is success:** two Macs uploading one capture must not fail the second. _Rejected:_ treating it as a conflict. _Reopen when:_ per-asset ownership exists.
- **The whole new UI is gated by `cloud-uploads`:** with the flag off the Library, detail page and mode picker behave and look exactly as before; Automatic is only disabled while the flag is on. _Rejected:_ shipping Automatic's Coming soon state always. _Reopen when:_ the flag is removed.
- **One shared readiness and fit contract:** `cloudReadiness` and `uploadFit` are pure shared selectors consumed by the Library, panel and Sweep. _Rejected:_ per-screen checks that drift. _Reopen when:_ Automatic upload or a new account state changes the rules.
- **Quota thresholds are committed share 75 % subtle / 90 % prominent, and quota errors use the server's bytes:** `committedPercent` drives the header bar, `missingBytes` drives QuotaExceeded copy. _Rejected:_ fixed client estimates or toasts while recording. _Reopen when:_ plans or trial capacities change the thresholds.
- **The dev simulator stays DEV-only:** 75 %/90 % capacity and transfer states exist only behind `import.meta.env.DEV`; production code never reads it. _Rejected:_ an env switch in packaged builds. _Reopen when:_ a real catalog API session exists.
- **The 1 GB streaming PUT spike on shipped Electron was not run** on this Linux builder; tests use a fake `fetch`, so real HTTP streaming and memory are unmeasured. Run it on macOS before opening uploads.

## Owner checklist before turning Cloud on

Every item is an operator action against production, and none is verified here. Run the `npx convex`
commands from `apps/cloud`; see its [README](https://github.com/niway-dev/kaipu-record/blob/main/apps/cloud/README.md).

1. Close uploads first: `npx convex run --prod cloud/access:setUploadsEnabled '{"enabled":false}'`.
   With no row, uploads read as **on**.
2. Check that the four `CLOUD_R2_*` values of the release environment point to a private bucket. The
   release fails without them. A deployment with no `R2_*` variables of its own has uploads
   unavailable, and its cleanup jobs log that they skipped.
3. Receive a real verification email: Cloud needs a verified address.
4. In `npx convex logs --prod`, see `cloud.job.ran` for the cleanup jobs, not `cloud.job.skipped`
   or `cloud.job.failed`.
5. Open uploads again with `'{"enabled":true}'`, turn on `cloud-uploads` for yourself, upload one
   recording and see the used space grow.
6. On a real account, move a synced item to Trash, restore it, then use Delete now. The cloud copy
   must disappear only on Delete now.
7. Turn on `library-sweep` for yourself, sweep five items (one per action), close, and check that
   "Undo all" returns the exact earlier state.
