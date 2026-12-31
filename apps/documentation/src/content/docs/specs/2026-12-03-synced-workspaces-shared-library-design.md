---
title: Synced workspaces, part 2 — one library shared by several Macs
description: Several Macs open the same Google Drive folder and see the same library. Kaipu checks the folder every few seconds, so a photo, video or recording that reaches the cloud from one Mac appears in Kaipu on the others. Cloud-only items show a cloud icon and download only when opened. One small layer ships the feature; upload state, a faster download and conflict handling are later improvements. Replaces layers 3 to 7 of the first synced-workspaces spec.
---

# Synced workspaces, part 2 — one library shared by several Macs

- **Status:** proposed (2026-12-03), re-scoped the same day after the owner asked for the smallest version that works. Tracker: [NIW2-912](https://linear.app/niway/issue/NIW2-912/synced-workspaces-a-workspace-connects-to-a-folder-in-a-cloud-account). Sits on top of layers 1 (safety) and 2 (connection model) of the [first synced-workspaces spec](/specs/2026-11-22-synced-workspaces-design/) and replaces its layers 3 to 7.
- **Decisions:** [Synced workspaces](/features/synced-workspaces/).

## Summary (one minute)

The owner tested layers 1 and 2 and found that a synced workspace "is just one more folder": a file added on another Mac does not show up in Kaipu. What they want is simple: connect their Macs to the same Drive folder, and when a photo or video exists in the cloud, it appears in the folder and in Kaipu on every Mac. Google Drive for desktop already does the transport. In Stream mode a file reaches the other Mac's folder as a cloud-only placeholder, expected (not yet verified) only once its upload has finished. What is missing is Kaipu noticing. One layer adds that: Kaipu re-lists the workspace every few seconds and on focus, lists ordinary photos and videos, and marks cloud-only items with a cloud icon without downloading them. No provider API, no login inside Kaipu, no native code, no conflict handling. Editing is one Mac at a time. Upload state, a faster download and the rest are improvements that can follow the release.

## What changes

| Thing                                                         | Today (layers 1–2)                                                                      | After the polling layer                                                |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| A file that reaches this Mac from another Mac                 | Not shown until something else re-lists the Library                                     | Appears in the open Library within about 15 seconds, or on focus       |
| A JPG, uppercase `.PNG` or uppercase `.MOV` put in the folder | Not listed                                                                              | Listed as "Not in the library yet" and viewable; not editable          |
| A file whose bytes are only in the cloud                      | Listed only if Kaipu recorded it; no visible state                                      | Cloud icon; listing never downloads it; opening it offers "Download"   |
| Editing the same project on two Macs                          | The last save wins, or the provider keeps a conflict copy that shows as a separate item | The same, documented: edit on one Mac at a time                        |
| A raw video in "Check and fix files" in a synced workspace    | Can be adopted as an item                                                               | Not adopted; it waits for its sidecar, or for a later "Add to library" |

## Decisions

| #   | Decision                                                                                                                                                                                                                                                           | Why                                                                                                                                                | Lands in                                          |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| 1   | A synced workspace is a library several Macs share; the provider's desktop client stays the only transport (no Drive API, no login inside Kaipu)                                                                                                                   | A Kaipu-side Google login complicates setup for non-technical users, and the non-sensitive `drive.file` scope cannot see files added outside Kaipu | [Synced workspaces](/features/synced-workspaces/) |
| 2   | Kaipu finds new files by polling: a re-list every ~15 s while a synced workspace is open, plus on start and on focus; listing never reads media bytes of cloud-only items (small `.kaipu/` sidecars keep the bounded read)                                         | Simpler than a folder watcher, and a missed poll is repaired by the next one. Folder events on File Provider folders coalesce or drop              | [Synced workspaces](/features/synced-workspaces/) |
| 3   | "In the cloud" means "the file exists in this Mac's folder". Cloud-only items show a cloud icon and offer "Download" (a plain read in a killable child process with a percentage); no upload state without native code                                             | It is the owner's model, and it is how Drive Stream already behaves. Kaipu reports no state it cannot read without native code                     | [Synced workspaces](/features/synced-workspaces/) |
| 4   | Ordinary photos and videos are listed read-only, with no identity minted for them                                                                                                                                                                                  | Keeps layer 1's rule that a synced vault never mints identities automatically, so two Macs cannot create two items for one file                    | [Synced workspaces](/features/synced-workspaces/) |
| 5   | One Mac edits a project at a time (last save wins or provider conflict copy). In synced workspaces, "Check and fix files" drops `adoptMedia` (raw media stays read-only until "Add to library") while keeping `mintIdentity` unticked for existing legacy sidecars | The owner asked for no concurrency handling; preventing automatic adoption stops two Macs from minting competing ids for raw media                 | [Synced workspaces](/features/synced-workspaces/) |
| 6   | Adding a synced folder that already holds `.kaipu/` without an identity asks "Wait" or "Use this folder" instead of silently minting one (accepted limit: a folder whose `.kaipu/` has not arrived yet cannot be told apart from a new one)                        | Prevents a second Mac from silently writing a conflicting workspace identity while `.kaipu/` is still syncing                                      | [Synced workspaces](/features/synced-workspaces/) |

## Layers

This spec's polling layer (**P1**, previously referred to as layer 3 of the stack) sits on top of layers 1 and 2 of the first spec and is unrelated to the first spec's layer 3 (the account picker).

| #   | What it builds                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Criteria   | Risk      | Depends on |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | --------- | ---------- |
| 1   | Synced-folder safety (built, in review, PR [#725](https://github.com/niway-dev/kaipu-record/pull/725))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | first spec | 🟡 Medium | —          |
| 2   | Connection model per Mac (built, in review, PR [#732](https://github.com/niway-dev/kaipu-record/pull/732))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | first spec | 🟡 Medium | 1          |
| P1  | **See what other Macs add.** A bounded re-list of the active synced workspace every ~15 s, on start and on focus, pushed from main to the open Library. Case-insensitive extensions, JPG and JPEG added (lowercase `.png` is already listed), raw media listed read-only as "Not in the library yet". A cloud icon for `SF_DATALESS` items, no media reads to list them, and a "Download" action on open (plain read with a percentage, no native code). The "add a workspace" flow stops minting an identity for a folder that already holds `.kaipu/`, and "Check and fix files" stops adopting raw media in a synced workspace. A short help page | AC1–AC9    | 🟡 Medium | 2          |

Layer P1 is the release. The improvements below are not planned layers; each gets its own issue and, if needed, its own design when the owner asks for it:

- Upload state on the Mac that adds a file ("uploading", "in the cloud"), through a signed native helper reading the Foundation upload keys. The 2026-11-22 spike saw these keys on Google Drive Stream, without a percentage.
- A faster download through a signed helper (`startDownloadingUbiquitousItem`, about ten times faster on the measured link), and "Free up space" (first spec's layers 4 and 5).
- "Add to library", which turns a raw photo or video into an editable item on one Mac.
- HEIC, and folders below the workspace root.
- Conflict-safe edits across Macs, if editing on two Macs at once becomes a real need.
- "Last seen" per Mac, and the account picker (first spec's layer 3).
- A warning when the provider\'s client is not running or is disconnected.

## Open questions

None blocking. Defaults that hold unless the owner objects:

1. **Folders.** Only the workspace root is listed, as today.
2. **Recordings from another Mac** (accepted by the owner on 2026-12-03). A recording whose video arrives before its project files is listed as a raw, read-only video, and becomes the normal item when its sidecar arrives.
3. **Download trigger.** Layer 3 downloads with a plain read: real progress, no native code, about ten times slower than the helper trigger on the one 4 GB measurement of 2026-11-22. This settles the first spec's open question 1 as its option (a) for now; the faster helper is a later improvement.

## Out of scope

- Any provider web API (Drive REST, Dropbox API) and any login inside Kaipu ([Synced workspaces](/features/synced-workspaces/)).
- Linux. Google ships no Drive for desktop client for Linux, so a Linux machine cannot join a shared library through this design.
- Upload state, the faster helper download, eviction, conflict handling, receipts and presence: the improvements list above.
- The Kaipu Cloud catalog ([NIW2-913](https://linear.app/niway/issue/NIW2-913/kaipu-cloud-per-workspace-cloud-catalog-from-stranded-pr-483-api)).

## Failures this must protect against

- Polling, listing or thumbnails download a cloud-only file the user did not open.
- A re-list over a large folder blocks the main process or freezes the Library.
- A file still being copied into the folder on this Mac is listed as a broken item, or opened half-written.
- Opening a cloud-only item fails with no way forward, or blocks the app while it downloads.
- A stalled provider freezes the Library, or a hung poll stops every later poll for good.
- A raw file is given an identity on two Macs and becomes two items.
- A recording's video arrives before its sidecar and is shown as corrupt, or is given a new id.

## Acceptance criteria

- [ ] **AC1** A supported file that arrives in the synced workspace on Mac B appears in Mac B's open Library within 20 seconds, with no restart, refresh or focus change. Focusing the window starts a poll when none is running. If the provider stalls a listing, the Library keeps its last list and the header shows "Checking the folder…" until the poll ends.
- [ ] **AC2** `photo.JPG`, `image.png` and `clip.MOV` put in the workspace root are listed as "Not in the library yet", can be viewed, offer no edit action, and create no `.kaipu` file. A local outside photo shows itself as its thumbnail; an outside video shows a generic video poster, because posters live in `.kaipu/`. Uppercase extensions are listed as raw media only: "Check and fix files" keeps ignoring them for adoption, as `vault-reconcile.ts` does today.
- [ ] **AC3** An item whose `SF_DATALESS` flag is set shows a cloud icon. Polling, listing and thumbnails never read its media data (small `.kaipu/` sidecars keep the bounded-read exception in [Synced workspaces](/features/synced-workspaces/) so a stalled provider never hangs a poll); a test asserts no media read happens. Opening it offers "Download". Download is a plain read in a killable child process (the layer 0 spike's trigger that needs no native code), shows a percentage from the file's growing allocated size, and opens the item when its data is local. A failed or timed-out download says so and leaves the item as it was. A download whose allocated size has not grown for 60 seconds offers Retry with the message that Drive may be busy uploading, because the layer 0 spike saw reads of an evicted file wait behind a running upload.
- [ ] **AC4** A re-list of a workspace with 1,000 files does not block the main process, and polls never overlap: a poll that is still running skips the next tick. The re-list runs off the main thread, like layer 1's killable reads; one still running after 60 seconds is abandoned and the next tick starts a fresh one. Quiet polls update the Library without flashing a loading spinner; stat-signature caching (skipping unchanged sidecars and pushing only on diff) is tracked as a follow-up if large folders show real polling overhead.
- [ ] **AC5** A file whose size changed between two consecutive polls, or that is first seen with a modification time less than one poll interval old, is listed as "Still copying" and cannot be opened until two polls see the same size. It is still listed, so AC1's bound holds. Files this Mac's Kaipu wrote itself (recordings, imports) skip the rule, because the app already knows when they are complete.
- [ ] **AC6** A help page "Use one library on several Macs" explains Stream mode, that files appear once they are uploaded, and that a project is edited on one Mac at a time. The synced-workspace header links it.
- [ ] **AC7** Polling, the new labels and "Download" exist only with the `synced-workspaces` flag on and the workspace's cloud folder features switch on. With either off, the Library behaves as today.
- [ ] **AC8** On Mac B, adding the existing shared Drive folder as a workspace through the current "add a workspace" flow opens the same library: the same items with the same ids. When a synced folder already holds a `.kaipu/` directory but no identity file, the add flow writes no identity on its own. It explains that the library may still be arriving from another Mac and offers "Wait" or "Use this folder"; only that explicit choice writes a fresh identity, which also covers libraries made before workspace identities existed. A folder with no `.kaipu/` directory gets a fresh identity, as today. A folder whose `.kaipu/` has not arrived at all cannot be told apart from a new one; the help page tells the user to wait until Drive shows the folder as synced before adding it on another Mac.
- [ ] **AC9** A Kaipu recording whose video arrives before its project files is listed as "Not in the library yet", read-only. When the project files arrive, it becomes the normal item with the id from its sidecar, without a restart, and no second item remains. In a synced workspace, "Check and fix files" never adopts raw media (`adoptMedia`): a video without a sidecar waits (staying read-only until "Add to library" ships), so two Macs cannot both adopt it. `mintIdentity` for an existing readable sidecar without an `assetId` stays available in "Check and fix files", starting unticked.

---

## Detail

### Why the plan changed, twice

On 2026-12-03 the owner tested layers 1 and 2 with the flag on and reported, in Spanish: "I don't see it loading while it uploads; it's just one more folder. I can't tell when it's in the cloud." Their goal: "connect my machines to the same folder and have the same data on all of them, so I can share photos or videos between machines just by putting them in a Drive folder".

A first rewrite of this spec planned nine layers: upload state through a native helper, conflict-safe edits with sibling revisions, per-Mac receipts and more. The owner rejected that scope the same day: "I don't want beastly observability, I just want it to work and to improve it over time … nothing like crazy concurrency." They also rejected a Kaipu-side Drive API: "configuring an API for Kaipu would start to complicate its use for non-technical people."

Their model of the feature: when a file exists in the cloud, it appears in the folder and in Kaipu. A 5 GB video appears on the other Mac only after its upload finishes, and that is acceptable.

### What the code lacks today

From a read-only review of the code on layer 2 (gpt-6.1-sol, 2026-12-03):

- **No folder polling or watching.** `renderer/src/features/library/hooks/use-local-library.ts:247–280` subscribes only to events the app itself emits. The re-list on focus runs only when an evicted item is already listed.
- **Narrow media list.** `main/library/library-vault.ts:53–63` lists only lowercase `.mp4 .webm .mov .m4v .png .gif`, at the root only. Media without a sidecar shows an unreadable-metadata placeholder.
- **Identity rule.** In a synced vault, passive reads never mint an identity (`library-vault.ts:1761–1773`); an explicit recording or import does. Decision 4 keeps it.

### Why not the Drive API

A second read-only analysis (gpt-6.1-sol, 2026-12-03) compared the client folder with a Kaipu-side Drive API backend:

- With the non-sensitive `drive.file` scope, Kaipu only sees files it created or the user picked. Files added from Finder, a phone or the Drive website stay invisible ([rclone Drive docs](https://rclone.org/drive/), [Remotely Save Drive notes](https://github.com/remotely-save/remotely-save/blob/master/docs/remote_services/googledrive/README.md)). Seeing them needs the restricted `drive` or `drive.readonly` scope and Google's restricted-scope verification ([Google scope guide](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)).
- With the API, Kaipu becomes a sync client: local cache, upload queue, resumable sessions, change polling, token expiry. Drive for desktop already does that, and keeps syncing when Kaipu is closed.
- Its one real gain is Linux, where Google ships no desktop client ([Drive system requirements](https://support.google.com/drive/answer/2375082)). Linux is out of scope for this feature.

### What macOS lets Kaipu know without native code

| Signal                              | What it tells                                                | Used in layer 3                                |
| ----------------------------------- | ------------------------------------------------------------ | ---------------------------------------------- |
| Directory listing plus `stat` sizes | Which files exist on this Mac, and if they are still growing | Yes                                            |
| `SF_DATALESS` in `st_flags`         | The file's data is not on this Mac right now                 | Yes (layer 1's probe)                          |
| NSURL ubiquitous upload keys        | Uploading or uploaded, on the Mac that adds the file         | No: needs a native helper, a later improvement |

Whether a file that is still uploading on Mac A can show up on Mac B is the provider's business. The expectation, from how Drive's resumable uploads work, is that it shows up only once the upload has finished. The release demo checks it with a large video; it is not verified yet.

### The release demo

Two Macs, one Google account, one shared Drive folder in Stream mode:

0. On B, add the shared Drive folder as a workspace. It opens the same library as on A (AC8).
1. Put a video and a JPG in the folder on A. Within about 20 seconds of Drive delivering them, both appear in Kaipu on B with a cloud icon (AC1, AC2, AC3).
2. Open the video on B. Kaipu offers "Download"; after it, the video plays.
3. Record on A. The recording appears on B as a normal item once its files have arrived (AC9).
4. Put a video of a few GB on A. Nothing partial appears on B while it uploads; it appears once Drive has delivered it.
