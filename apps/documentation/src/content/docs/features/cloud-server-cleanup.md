---
title: Cloud server cleanup
description: Scheduled cleanup of cloud upload reservations, deferred deletes, deleted-account objects and orphans, plus the cloud:uploads operator switch.
lastVerified: 2026-12-28
paths:
  - apps/server-hono/src/jobs
  - apps/server-hono/src/cloud
  - apps/server-hono/scripts
  - apps/server-hono/wrangler.jsonc
  - packages/application/src/cloud
  - packages/infra-db/src/repositories
  - package.json
---

## What it does

Every 15 minutes the API Worker settles cloud work that no device or request will finish:
abandoned upload reservations, deletes whose object removal failed or was deferred, objects left
by deleted accounts, and scan orphans in storage. Operators read or flip the global upload
switch with `bun run cloud:uploads status|on|off`. The cron runs regardless of the desktop feature
flags, so cleanup never strands files.

## How it works

- `wrangler.jsonc` declares the `*/15 * * * *` trigger; `scheduled()` builds the Neon client and
  cloud repositories and awaits `runScheduledJobs` with `tryGetStorage()`.
- Four bounded jobs run in `runScheduledJobs`, each in its own `try/catch`:
  `sweepExpiredReservations` (100), `retryPendingDeletes` (100), `purgeAccountObjects`
  (5 jobs, 5 attempts, 1000 objects) and `sweepOrphanObjects` (10 accounts touched in the last
  24 h, selected in `md5(user_id || slot)` order; up to 100 list pages and 100 deletes per
  account, rotating which prefix goes first by slot).
- A failed job logs one `cloud.sweep.failed` line naming the job and a sanitized error name,
  never skips the remaining jobs, and the run throws after the summary line when any failed so
  Cron Events records the failure. The orphan sweep logs `cloud.sweep.orphans`, and the run logs
  one `cloud.sweep` summary. Event payloads carry counts, ids and error names only.
- `cloud:uploads` runs `apps/server-hono/scripts/cloud-uploads.ts` from the repo root through
  `scripts/require-env.sh` and `packages/infra-db/.env`. `status` only reads; `on`/`off` upsert
  the single `cloud_control` row and never print `DATABASE_URL`. Off makes new upload intents
  fail with SERVICE_UNAVAILABLE and `/me/storage` report `uploadsEnabled: false`; downloads,
  deletes and already-issued ticket PUTs are not cut.
- The purge query returns only jobs whose `user` row no longer exists and whose attempts are
  below `maxAttempts`, so exhausted jobs cannot crowd out later ones. It also waits a full ticket
  window (upload ticket TTL plus reservation grace) after the job was enqueued before picking it
  up, so a ticket issued before the enqueue cannot still land an object after the job is done. A
  ticket issued between the enqueue and the user delete is not covered; whoever adds account
  deletion must enqueue in the same transaction as the delete. Each
  prefix is re-listed until empty, and a job is marked done only after every prefix comes back
  empty; spending the per-run object budget returns `exhausted: true` without counting an attempt.
- On each orphan page the sweep lists storage first and looks revisions up second, because a
  revision row is inserted before its ticket is signed; the reverse order could delete a fresh
  reservation's object. Legacy one-segment keys are skipped, and an expired/deleted revision's
  object waits until its ticket window closes.
- No database schema or migration is introduced by this feature.

## Decisions

- **The cron always runs; only uploads are behind the `cloud:uploads` switch and the
  `cloud-uploads`/`library-sweep` flags.** Why: purge and recovery must never depend on a UI
  flag, or files outlive the account or storage accounting. _Rejected:_ gating cleanup behind the
  feature flags. _Reopen when:_ cleanup cost or incident response needs a separate operator
  pause beyond stopping new uploads.
- **A missing `cloud_control` row reads uploads as enabled (ON).** Why: the switch is for
  stopping uploads, not for starting them; `status` on a fresh database must be readable without
  writing. _Rejected:_ treating a missing row as paused. _Reopen when:_ the baseline migration
  seeds `uploads_enabled = false`, or every environment bootstraps the row before serving.
- **Purge only touches deleted accounts and has an object budget per run.** Why: enqueue can
  precede the user delete, and deleting a live account's objects is irreversible; bounding R2
  deletes avoids one large account monopolising the Worker invocation. _Rejected:_ trusting
  the queue row alone or deleting every object in one tick. _Reopen when:_ account deletion
  and enqueue become one transaction, or storage limits no longer require a budget.
- **Each job is isolated, idempotent and bounded, and logs counts only.** Why: one failing
  job must not block the others, overlapping runs must be harmless, and logs must never carry
  URLs, keys, titles or user content; throwing after the summary makes Cron Events show the
  failed run without hiding any job's output. _Rejected:_ one shared `try/catch` around the
  whole sweep, per-object log lines, or throwing before the remaining jobs run. _Reopen when:_
  scheduling moves to Queues/Workflows with per-job retries and observability.
- **The orphan sweep orders accounts by a hash of user id and the 15-minute run slot, caps pages
  and deletes per account, and rotates prefix order by slot.** Why: selection is read-only and
  has no stored cursor, so a fixed account order with a limit would starve later accounts and a
  fixed prefix start would keep `img/` unreachable; the slot hash rotates both while per-account
  budgets keep every selected account moving within Worker limits. _Rejected:_ writing
  `updated_at` to claim accounts (keeps them in the 24 h window forever), arbitrary database
  order, a shared per-run budget, or unbounded list pages/deletes. _Reopen when:_ storage
  listing becomes cheap enough for a full global scan or a stored cursor (a schema change) is
  allowed.
- **Confirmation never promotes a reservation whose asset is tombstoned (`deleted_at` set).**
  Why: a ready revision behind a hidden asset cannot be listed or deleted and no sweep removes
  it; keeping it reserved lets the normal expiry release its bytes. _Rejected:_ flipping the
  revision to ready while skipping only the asset pointer. _Reopen when:_ a supported workflow
  restores tombstoned assets.

## Gotchas

- **Thumbnail checksum is not compared with the declared digest.** Confirmation checks the
  thumbnail's size, that it is `image/jpeg`, and that R2 returned a stored checksum; the exact
  thumbnail sha256 is not persisted in `cloud_revision`, so comparing it needs a schema change.
  Open until that column exists.
- **A malformed list cursor reaches the repository as "no cursor" only if a caller bypasses the
  API contract.** The API validates cursors with `assetCursorSchema` and returns 400; the
  repository still decodes defensively rather than throwing.
- **With no control row, `status` says enabled and uploads are open.** Run `cloud:uploads off`
  against a new environment before opening the Cloud UI.
- **An account that needs more than the per-account page cap is not fully swept in one run.**
  The next run restarts at the beginning of the account (and of a prefix), so content past the
  cap waits for a run where it comes into range; fixing this needs a stored cursor, a schema
  change.

## Owner checklist before turning Cloud on

Not verified — every item is an operator action against production.

1. Merge and deploy step 1.
2. Close uploads first: `bun run cloud:uploads off` against production. With no row in the
   table, uploads read as **on**.
3. Check that the production database has the `cloud_*` tables, and that the release secrets
   `R2_*` point to the private bucket. This plan did not verify either one.
4. Receive a real verification email: Cloud needs a verified address.
5. Add the rate limiting rules in Cloudflare.
6. See `cloud.sweep` in the Workers logs.
7. `bun run cloud:uploads on`, turn on `cloud-uploads` for yourself, upload one recording and see
   the used space grow.
8. Turn on `library-sweep`.
9. The API Worker must be on the paid plan (not verified).
