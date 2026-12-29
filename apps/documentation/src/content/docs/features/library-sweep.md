---
title: Library Sweep
description: Sweep decides old captures in a session — Trash, Keep for 90 days, favourite and upload, Later, Delete now — applies in one batch, can undo every change, and keeps Library favourites.
lastVerified: 2026-12-29
paths:
  - apps/kaipu-record/src/shared/sweep-session.ts
  - apps/kaipu-record/src/shared/types/library-sweep.ts
  - apps/kaipu-record/src/shared/ui-map.ts
  - apps/kaipu-record/src/main/library/sweep-service.ts
  - apps/kaipu-record/src/main/library/sweep-flag.ts
  - apps/kaipu-record/src/main/library/sweep-apply-gate.ts
  - apps/kaipu-record/src/main/library/library-vault.ts
  - apps/kaipu-record/src/main/cloud/transfers/transfer-service.ts
  - apps/kaipu-record/src/renderer/src/features/sweep/use-sweep-session.ts
  - apps/kaipu-record/src/renderer/src/features/sweep/sweep-candidate.ts
  - apps/kaipu-record/src/renderer/src/features/sweep/sweep-logic.ts
  - apps/kaipu-record/src/renderer/src/features/sweep/library-sweep.tsx
  - apps/kaipu-record/src/renderer/src/features/sweep/sweep-cloud-sheet.tsx
  - apps/kaipu-record/src/renderer/src/features/sweep/sweep-media.tsx
  - apps/kaipu-record/src/renderer/src/features/sweep/sweep-overlay.module.css
  - apps/kaipu-record/src/renderer/src/pages/library/library-page.tsx
  - apps/kaipu-record/src/renderer/src/ui/toast-store.ts
  - packages/brand/src/index.ts
  - packages/ui/src/molecules/toast-list.tsx
  - apps/kaipu-record/ui-catalog/catalog/library.ts
  - apps/kaipu-record/ui-catalog/profiles.ts
  - apps/kaipu-record/ui-catalog/fixtures/seed-vault.ts
---

## What it does

Sweep decides old local captures one at a time: Trash (30 days), Keep (hidden from Sweep for 90
days), Cloud (favourite and upload), Later (to the back of the line) or Delete now (permanent once
the batch finalizes). Nothing changes until the session applies, and a batch can be undone. Library
favourites also work without Sweep: a star badge on the card, one filter chip, and a menu toggle.

## How it works

1. Sidecars gain optional `favorite?: boolean` and `sweepKeptUntil?: number`, validated in `isSidecarShape`; old sidecars stay valid. A raw read keeps absent distinct from `false`, so undo restores the exact previous value.
2. The queue is pure: local and local-and-cloud items only, oldest first, with an age filter of 30 days (default), 90 days or all. It leaves out read-only, cloud-only, uploading, favourites and `sweepKeptUntil` in the future. It is snapshotted at open; later refreshes only remove disappeared cards and never reorder.
3. The reducer is pure: `trash`, `keep`, `cloud`, `favoriteOnly`, `later`, `deleteNow` and `undo`. Later moves the current card to the end once; a second Later does nothing. Undo restores the last card in its old position with the direction it left by. Selectors count actions, bytes freed now (Delete now), in 30 days (Trash), to upload, and progress.
4. `cloud` means favourite plus upload; an item already in the cloud only gets the favourite. An unreadable or missing catalog cache fails closed (favourite saved, no upload). `sweepUploadFit` subtracts every upload already decided this session.
5. Hints are pure: never opened, biggest file, already exported (lineage) and possible duplicate. Duplicates are same-kind, exact-byte items; only those are hashed, bounded, in the background, cancelled when Sweep closes or the workspace/account changes, and never on an evicted file. No hash, no hint.
6. `sweep-apply` returns `{ batchId, applied, failed }`; one failed item never stops the batch. Trash and Delete now reuse `VaultTrash` (Delete now uses deferred `immediate-delete`), then uploads queue after local changes without waiting for them.
7. `sweep-undo(batchId)` is bound to its workspace and account: restores Trash entries and previous sidecar values, cancels this batch's uploads, and deletes only cloud copies proven created by this batch at the current revision; older or unproven copies stay and report `cloud-origin-unproven`. A failed Delete-now restore becomes normal Trash. Partial undo prunes successes and keeps the batch; Retry appears only when a failure is retryable (`upload-cancel-failed`, `cloud-delete-failed`, `evicted`, `failed`), not for `cloud-origin-unproven` or `already-live`.
8. `sweep-finalize(batchId)` purges only that batch's deferred Delete-now entries. Window close, renderer reload, workspace/account switch and a new Sweep finalize affected batches; turning the flag off does not. Quit waits for an apply, not for uploads; next start's purge covers a crash.
9. An open session applies through `registerSwitchFlush`, on screen unmount, and on route change; the unmount path still shows the result toast, while a workspace-switch flush announces any skipped items (the switch finalizes the batch, so it offers no Undo). Turning `library-sweep` off before unmount discards instead of applying. The transfer queue survives restarts.
10. Entry: a Sweep toolbar button with the 30+ queue count (or a check at 0) and a Kai nudge bottom right at most once in 30 days (Not now / Sweep them). The intro card has counts for 30+/90+/Everything, the gesture legend, the synced-workspace note, and Enter starts / Esc closes.
11. The deck is a three-card stack: drag under 6 px inspects, 12 px is the dead zone, 110 px decides, rotation is `dx * .05deg`, fly-out 340 ms; `pointercancel` only resets. Every decision is bound to the card's assetId and ignored if reconcile changed the top card or a fly-out is pending. Side zones show counts and mini piles; segmented progress, filter chip (disabled while busy; an empty range returns to the intro, not an empty summary, and a restart stays on the intro with the overlay open), counter and close sit in the header. Keys: ← Trash, → Keep, ↑ Cloud, ↓ Later, ⌫/Delete Delete now, Z undo, Space inspect. Keys ignore repeats, focused inputs and open dialogs; Space activates a focused Inspect button instead of closing it; buttons cover every gesture. Focus is trapped and returned; a live region announces decisions; `prefers-reduced-motion` drops particles, wiggle and rotation; dragging disables card animations and at 720 px the side columns narrow to fit.
12. Up by readiness (`sweepCloudOffer`): `ready` + fits uploads when Sweep closes; `local-only` opens a sheet whose first option sets Manual for this workspace; `signed-out`/`email-unverified` use the same sheet with sign-in or verify first and keep the session in place; `flag-off`, `uploads-paused`, `not-available`, `unknown` and GIFs favourite only with the stamp and button reading FAVOURITE; `too-big`/`over-quota` say how much is missing and offer the favourite, checked before any readiness sheet. An open readiness sheet derives its mode from current readiness: sign-in resolving to `local-only` offers Turn on, verification updates, and `uploads-paused`/`not-available` give a final message with the favourite option. The sheet re-evaluates `sweepCloudOffer` before deciding, so sign-in or turning Cloud on can still turn a GIF, too-big or over-quota card into favourite-only or its refusal sheet; closing the sheet cancels any in-flight Manual switch or sign-in so it decides nothing. The Cloud strip shows ON/OFF and space left after this session's uploads. Cards show age (accent dot at 90+), workspace, title, kind, dimensions, duration, size, "Also in Cloud" and hints; muted autoplay is top card only, back cards use thumbnails, evicted items request no media. Inspect mounts outside the 372 px shell over the full Sweep area and shows preview with Type, Captured, Size, Dimensions, Duration, Workspace, From, and arrows still decide. Trashing a cloud item says once per session that its cloud copy goes too.
13. Space (D10): the strip shows Freed so far (Delete now bytes) and In 30 days (Trash bytes); the summary offers Free it now, which confirms and applies the batch's Trash as Delete now so it finalizes with the batch. The summary has four stats, Undo last and Done. Closing applies, then a Library toast shows the counts, Undo all and (when something went to Trash) Open Trash; Open Trash keeps the toast and Undo reachable. Finalize runs only when the toast is closed or times out — never on Undo all, Open Trash or eviction by the toast cap; a new Sweep open dismisses any previous Sweep toast across remounts because main already finalized that batch, even when the start is closed mid-open. Skipped items are named with reasons; a partial undo keeps the batch and shows the failures without finalizing on timeout, and a rejected undo call offers a sticky Undo all retry; a failed apply shows its own toast.
14. Analytics: `sweep_opened`, `sweep_finished` (applied counts per action, failed) and `sweep_undone` (restored, failed, refusal). Counts only, never file names.

## Contracts

- Nothing is deleted or moved until apply; undo restores items and previous sidecar values, cancels uploads, deletes only proven batch-created copies, and keeps failed work for retry.
- A deferred `immediate-delete` entry ends restored, demoted to normal Trash, or finalized; undo failure never deletes it. A crash is settled by the next start purge.
- `shared/**` takes no value import from a workspace package; main validates every IPC payload. Destructive keys and gestures never fire from key repeat, focused inputs or open dialogs; when unsure, keep the file and the cloud copy.

## Modes & flags

- `library-sweep` is a release flag, off by default. With it off there is no Sweep button, nudge, overlay, localStorage or call; only Trash and favourites show. `sweep-apply`, `sweep-begin` and hashing refuse while off; undo and finalize still work for applied batches.
- Cloud uploads still require `cloud-uploads` and the workspace's Manual upload mode.

## Decisions

- **Up means favourite and upload; an item already in the cloud becomes favourite only:** matches the gesture and avoids a second upload. _Rejected:_ a separate upload action. _Reopen when:_ automatic upload ships.
- **Keep hides an item from Sweep for 90 days:** a permanent hide would silently lose items. _Rejected:_ forever. _Reopen when:_ users see the same items too often.
- **Later moves a card to the end once; a second Later does nothing:** keeps the session moving without a dead-end loop. _Rejected:_ unlimited Later. _Reopen when:_ usage shows it is needed.
- **Session quota counts planned uploads:** the sixth video cannot pass against space the first five already reserved. _Rejected:_ checking each item alone. _Reopen when:_ a server reservation replaces the client check.
- **Undo deletes only copies proven created by the batch:** an older cloud copy belongs to the user; unproven copies stay and are reported. _Rejected:_ trusting the local catalog cache. _Reopen when:_ the server returns a per-batch creation id.
- **Deferred Delete-now entries finalize when abandoned, with next-start purge as crash net:** no timer, no restorable orphan. _Rejected:_ a short main-process timer. _Reopen when:_ undo must survive a restart.
- **Free it now applies a batch's Trash as Delete now after confirmation:** otherwise those bytes only free in 30 days. _Rejected:_ a second IPC to purge batch entries. _Reopen when:_ main can purge per batch.
- **Sign-in and verification run in the deck's sheet, not another route:** the session stays alive. _Rejected:_ navigating to sign-in. _Reopen when:_ paste-code needs a full page.
- **The whole UI is behind `library-sweep` with no surface or call when off:** an unasked path must not move files. _Rejected:_ showing it read-only. _Reopen when:_ the flag ships on.

## Gotchas

- A card that leaves the Library between snapshot and apply is `not-found`; one open in an editor or uploading gets the Trash's skip reason. Uploads progress in the transfers panel; a failed upload keeps the favourite.
- `sweep-finalize` clears the deferred mark before removal; a failure is picked up by the next purge. The revision check reads before `deleteCloudCopy`, leaving one check-then-delete race with another device confirming in between.
- A failing apply shows its own toast; the screen adds no second one. A partial undo keeps the batch and never finalizes on timeout; closing it leaves the batch for main to settle on the next Sweep, window close or next start.
- The catalog's Sweep states undo every decision before leaving the deck; the toast state closes and finalizes its batch, then restores the vault.
