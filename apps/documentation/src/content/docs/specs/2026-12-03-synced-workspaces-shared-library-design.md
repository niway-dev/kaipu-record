---
title: Synced workspaces, part 2 — one library shared by several Macs
description: Re-plans synced workspaces around the owner's goal. Several Macs point at the same Google Drive or iCloud folder and see the same library. A file added on one Mac appears on the others without a refresh. Each item shows honestly whether it is on this Mac, in the cloud, uploading or unknown. Ordinary photos and videos dropped in the folder are listed and can be added to the library. Two Macs never silently overwrite each other's work. Replaces layers 3 to 7 of the first synced-workspaces spec.
---

# Synced workspaces, part 2 — one library shared by several Macs

- **Status:** proposed (2026-12-03). Tracker: [NIW2-912](https://linear.app/niway/issue/NIW2-912/synced-workspaces-a-workspace-connects-to-a-folder-in-a-cloud-account). Sits on top of layers 1 (safety) and 2 (connection model) of the [first synced-workspaces spec](/specs/2026-11-22-synced-workspaces-design/) and replaces its layers 3 to 7.
- **ADRs:** [a synced workspace is a shared library: other Macs' files are discovered, and raw media is listed before it is adopted](/architecture/decisions/0071-a-synced-workspace-is-a-shared-library-raw-media-is-listed-before-it-is-adopted/) (new).

## Summary (one minute)

The owner tested layers 1 and 2 and found that a synced workspace "is just one more folder". Nothing shows a file uploading or reaching the cloud. What they want is to connect several Macs to the same Drive folder and see the same photos, videos and recordings on all of them. The first plan built safe access to a cloud folder and left the visible part for its last layers. This spec reorders the work around the one demo that matters: drop a video on Mac A, see it appear on Mac B without a refresh, open it there, and see on A that the upload was confirmed. The safety rules from layer 1 stay. Account picking and "Free up space" move after the sharing loop. Release requires layers 3 to 8 below; layer 9 can follow it.

## What changes

| Thing                                                 | Today (layers 1–2)                                      | After                                                                              |
| ----------------------------------------------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| A file another Mac adds to the folder                 | Not shown until something else re-lists the Library     | Appears on its own within seconds of arriving on this Mac                          |
| Whether a file is safe in the cloud                   | Nothing says so                                         | Per item: on this Mac, not downloaded, uploading, uploaded, error, or "can't tell" |
| The workspace header                                  | Plain folder name                                       | "Shared folder · Google Drive · account · folder", plus one activity summary       |
| A JPG, HEIC or uppercase `.MOV` dropped in the folder | Not listed; a video without metadata shows "unreadable" | Listed as "Added outside Kaipu", playable, and "Add to library" makes it editable  |
| Two Macs editing the same project or tags             | The last writer silently wins                           | Both versions are kept and shown for comparison; nothing is lost                   |
| Setting up a second Mac                               | Undocumented; risks creating a new empty workspace      | "Use an existing shared folder" adopts the same workspace and says what it found   |

## Decisions

| #   | Decision                                                                                                                                                        | Why                                                                                                                                                    | ADR         |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------- |
| 1   | The sharing loop comes first: discovery and visible state ship before account picking, download progress and "Free up space"                                    | It is the demo the owner asked for, and the only part of the feature a user can see                                                                    | 0071 (new)  |
| 2   | State has three separate dimensions: availability, transfer and integrity. "Can't tell" is a real value and is never shown as a fact                            | One combined state hides information, and an invented "Uploaded" badge is worse than none                                                              | 0071 (new)  |
| 3   | Discovery is a folder watcher plus bounded rescans (start, focus, overflow, manual). Nothing is hydrated to list it                                             | It needs no native code. Events coalesce or drop, so rescans are the safety net                                                                        | reuses 0069 |
| 4   | Upload state comes from a small signed native helper (Foundation URL resource keys), split from discovery                                                       | Electron cannot read those keys. The helper carries signing and per-provider risk that must not block discovery                                        | reuses 0069 |
| 5   | Media dropped from outside is listed read-only, without minting an identity. "Add to library" is an explicit, one-Mac action that creates the item              | Two Macs adopting the same file automatically would race and create duplicate ids. Layer 1 keeps "a synced vault never mints identities automatically" | 0071 (new)  |
| 6   | Divergent edits are kept, never merged or dropped: an edit save checks the revision it started from, and a mismatch writes a sibling revision the user resolves | A lock file synced by Drive cannot stop two offline Macs. Preserving both is the only safe default                                                     | 0071 (new)  |
| 7   | New shared items get a storage name that is unique across Macs, while the title the user sees stays the same                                                    | Two Macs offline can both pick "Recording 3.mp4". The provider would then rename one file apart from its sidecar                                       | 0071 (new)  |
| 8   | "Last seen" comes from per-Mac receipt files in the shared folder, worded as "last seen", never "online"                                                        | Nothing else tells Mac A that Mac B indexed a take. Receipts are eventually consistent and can be stale                                                | 0071 (new)  |

## Layers

| #   | What it builds                                                                                                                                                                                                                                                                                                                                                     | Criteria           | Risk      | Depends on |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------ | --------- | ---------- |
| 1   | Synced-folder safety (done, PR [#725](https://github.com/niway-dev/kaipu-record/pull/725))                                                                                                                                                                                                                                                                         | first spec         | 🟡 Medium | —          |
| 2   | Connection model per Mac (done, PR [#732](https://github.com/niway-dev/kaipu-record/pull/732))                                                                                                                                                                                                                                                                     | first spec         | 🟡 Medium | 1          |
| 3   | **Discovery and honest availability, no native code.** Folder watcher plus bounded rescans on the active workspace and `.kaipu/`. Availability per item from `SF_DATALESS`, with "can't tell" kept apart from "not downloaded". Shared-folder header with "last checked"                                                                                           | AC1, AC2, AC3, AC4 | 🟡 Medium | 2          |
| 4   | **Upload state through a native helper.** A signed helper reads the Foundation upload and download keys for Google Drive Stream and iCloud. Each item shows waiting, uploading, uploaded or error, tied to the file's generation. A recording shows "video uploaded" apart from "project files uploaded". Anything the provider does not report stays "can't tell" | AC5, AC6, AC7      | 🔴 High   | 3          |
| 5   | **Photos and videos dropped from outside.** Extensions are matched case-insensitively, JPEG, PNG and HEIC are added, and subfolders get an agreed scope. Raw media is listed as "Added outside Kaipu", playable after an explicit download, with "Add to library". "Waiting for project files" shows when media arrives before its sidecar                         | AC8, AC9, AC10     | 🟡 Medium | 3          |
| 6   | **Two Macs never lose each other's work.** Storage names unique across Macs. Edit saves check their base revision and keep divergent revisions side by side. Tags merge per tag instead of replacing the file. Possible conflict copies are grouped, and nothing is ever auto-deleted                                                                              | AC11, AC12, AC13   | 🔴 High   | 3          |
| 7   | **Set up another Mac.** "Use an existing shared folder" adopts the workspace identity once it has arrived, never creates a fresh empty one, explains what the provider must finish, and links a short help page                                                                                                                                                    | AC14, AC15         | 🟢 Low    | 2, 3       |
| 8   | Open a cloud-only item on purpose: a fast download with real progress where it is reported, and "Free up space" (evict). First spec's layers 4 and 5, re-scoped                                                                                                                                                                                                    | AC16               | 🟡 Medium | 4          |
| 9   | Per-Mac receipts ("MacBook last saw this workspace at 14:32") and the "Connect a cloud folder…" account picker (first spec's layer 3)                                                                                                                                                                                                                              | AC17               | 🟢 Low    | 7          |

## Open questions

1. **HEIC.** Can the player and thumbnails show HEIC through Chromium, or does it need a conversion? Default: list HEIC and show it through a macOS thumbnail; full support follows a short check in layer 5.
2. **Subfolders.** Today only the workspace root is listed. Default: the root plus one level of plain folders (for example `Photos/`), never `.kaipu/`. Deeper trees come later.
3. **Native helper shape.** A separate signed command-line helper or a native Node addon? Default: a helper binary run from the main process with a timeout, like the killable child that layer 1 uses for reads, because a crash there cannot take down the app.
4. **Editing the same project on two Macs at once.** Is "both versions kept, you pick" enough for release, or is "finish on one Mac, then switch" an acceptable first limit? Default: both versions kept (layer 6). Real-time co-editing is out of scope.

## Out of scope

- Any provider web API (Drive REST, Dropbox API) and any login inside Kaipu. The provider's own client stays the only transport ([ADR 0069](/architecture/decisions/0069-kaipu-syncs-through-the-providers-own-client-and-evicts-never-deletes/)).
- Dropbox sync state. Its API does not expose it; Dropbox folders get discovery and availability only.
- Real-time co-editing, presence or "online" status.
- The Kaipu Cloud catalog ([NIW2-913](https://linear.app/niway/issue/NIW2-913/kaipu-cloud-per-workspace-cloud-catalog-from-stranded-pr-483-api)); file-based sharing must not depend on it.
- Reading Google Drive's private databases or its extended attributes as an upload signal.
- OneDrive until a real account has been checked.

## Failures this must protect against

- Listing, thumbnails or the watcher download a cloud-only file the user did not open.
- "Uploaded" stays on a file that changed after the upload was confirmed.
- A probe that times out shows "Not downloaded" or "Only on this Mac" instead of "can't tell".
- A green badge on the video while the webcam, cursor or edit files have not uploaded.
- A file from Mac B never appears on Mac A because one watcher event was dropped.
- Watcher event storms (a 500-file copy) freeze the Library or start 500 rescans.
- Media arrives before its sidecar and is shown as corrupt, or is adopted with a new id.
- Both Macs adopt the same dropped file and create two items for one video.
- Two Macs offline record "Recording 3" and the provider separates one video from its sidecar.
- An autosave from Mac B replaces an edit made on Mac A, or prunes an asset A still needs.
- Two Macs add different tags and one set disappears.
- A provider conflict copy is deleted because its name looks like a duplicate.
- A second Mac opens the shared folder before the identity file has arrived and creates a new workspace there.

## Acceptance criteria

- [ ] **AC1** A supported file copied into the shared folder on Mac A appears in Mac B's open Library within 10 seconds of the file arriving on Mac B, with no restart, focus change or refresh.
- [ ] **AC2** A burst of 500 files coalesces into at most a few rescans. The Library stays responsive, and a dropped watcher event is recovered by the next rescan (on start, focus, overflow or the manual button).
- [ ] **AC3** Listing and thumbnails never read the data of a file whose `SF_DATALESS` flag is set. A test asserts no read happens.
- [ ] **AC4** Availability shows "On this Mac", "Not downloaded" or "Can't tell". A probe that fails or times out shows "Can't tell", never "Not downloaded".
- [ ] **AC5** On Google Drive Stream and iCloud, a new recording moves from "Waiting to upload" to "Uploading" to "Uploaded" as the provider reports it. A provider that reports nothing shows "Can't tell".
- [ ] **AC6** Modifying a file clears its "Uploaded" state until the provider confirms the new version.
- [ ] **AC7** A recording shows "Uploaded" only when the video and every project file it needs are confirmed; otherwise it shows "Video uploaded, project files pending".
- [ ] **AC8** `photo.JPG`, `clip.MOV` and `image.heic` dropped into the workspace are listed as "Added outside Kaipu" without creating any `.kaipu` file.
- [ ] **AC9** "Add to library" on one Mac creates exactly one item. The other Mac shows that item, not a second copy, once the files arrive.
- [ ] **AC10** A video whose sidecar has not arrived yet shows "Waiting for project files" and becomes a normal item when the sidecar arrives, with the same id.
- [ ] **AC11** Two Macs that create an item with the same title while offline end with two items, each with its own media and sidecar, after both sync.
- [ ] **AC12** An edit saved on Mac B from a stale base keeps both revisions, and the editor offers a choice. No edit asset either revision references is pruned.
- [ ] **AC13** Tags added on two Macs from the same starting set are all present after both sync.
- [ ] **AC14** On a second Mac, "Use an existing shared folder" on a folder whose identity has not arrived waits and says so. It never writes a new identity there.
- [ ] **AC15** A help page "Use one library on several Macs" is linked from the shared-folder header.
- [ ] **AC16** Opening a cloud-only item downloads it on request, with progress where the provider reports it, and "Free up space" evicts only uploaded files.
- [ ] **AC17** Each Mac writes its own receipt file. The header lists the other Macs as "last seen <time>", and a stale receipt is never shown as online.

---

## Detail

### Why the plan changed

On 2026-12-03 the owner tested layers 1 and 2 with the flag on and reported, in Spanish: "I don't see it loading while it uploads; it's just one more folder. I can't tell when it's in the cloud." Their goal: "connect my machines to the same folder and have the same data on all of them, so I can share photos or videos between machines just by putting them in a Drive folder". After reading this plan's direction, they said they cannot release the feature in its current state.

A critical product review (gpt-6.1-sol, read-only, 2026-12-03) compared the first spec and the code on layer 2 with that goal. Its findings, with the code it cites:

- **Upload visibility was planned for layer 5** of the first spec, after account picking and downloads.
- **No folder watching.** `renderer/src/features/library/hooks/use-local-library.ts:247–280` subscribes only to events the app itself emits, and its comment says main does not watch the folder. The re-list on focus runs only when an evicted item is already listed.
- **Narrow media list.** `main/library/library-vault.ts:53–63` lists only lowercase `.mp4 .webm .mov .m4v .png .gif`, at the root only (`:1428–1430`). Media without a sidecar shows an unreadable-metadata placeholder (`:1750–1773`). `main/library/import-video.ts:100–103` refuses a file that is already inside the vault.
- **Local-only coordination.** The write mutex is an in-process Map (`main/library/atomic-write.ts:6–24`). `.kaipu/tags.json` is replaced whole (`main/library/tag-repository.ts:153–155, 300–310`). Edit sessions write JSON, assets and metadata separately, with no revision check (`main/library/video-edit-session.ts:155–180, 218–233`). Names are reserved against this Mac's view only (`library-vault.ts:744–766`).
- **Identity rule.** Passive reads never mint an identity (`library-vault.ts:1761–1773`). An explicit new recording or import still does (`:750–766`, `:871–925`). The rule therefore blocks only automatic adoption of raw drops, which this spec answers with decision 5.

The data-loss scenarios in the last two bullets come from reading the code. Nobody has reproduced them.

### What macOS lets Kaipu know

| Signal                                          | What it tells                                | Limits                                                                                                                                | Native code?                    |
| ----------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| `SF_DATALESS` in `st_flags`                     | The file's data is not on this Mac right now | Strong at the moment it is read, and says nothing about upload. Recheck around an open                                                | No (the CLI probe from layer 1) |
| Zero allocated blocks under a CloudStorage path | A conservative safety guess                  | Heuristic: sparse local files also have zero blocks                                                                                   | No                              |
| NSURL ubiquitous upload/download keys           | Uploading, uploaded, downloading, errors     | Documented for iCloud. Google Drive Stream reported upload booleans in the 2026-11-22 spike, with no percentage: experimental support | Yes                             |
| `NSMetadataQuery` percentages                   | iCloud transfer percentage                   | Only where the metadata is exposed                                                                                                    | Yes                             |
| `NSFileProviderManager`                         | The provider's own domains                   | Not an observer of Google's or Dropbox's extensions                                                                                   | Yes, and access is unproven     |
| Dropbox HTTP API                                | Remote files only                            | Dropbox states that the API does not expose desktop sync status                                                                       | —                               |
| Folder events plus rescans                      | New, changed and removed paths on this Mac   | Not proof of network transfer. Events coalesce                                                                                        | No                              |
| Receipt files written by each Mac               | Which Mac indexed what, and when             | Eventually consistent, and can be stale                                                                                               | No                              |

### How other products handle it

- **Obsidian on iCloud:** a plain folder vault with a rebuildable local index. Its status icons belong to Obsidian Sync, not to iCloud.
- **Eagle on Drive:** documents a flow to load the same library on the next computer, and leaves transfer state to the provider.
- **Apple Photos:** shows aggregate library status at the bottom of the grid, with paused reasons.
- **Dropbox:** separates availability from activity in Finder icons and the menu bar.

Lesson: show aggregate activity and errors where the user looks at the library, separate availability from transfer, and never claim certainty the provider did not give.

### Is layer 1 over-built?

No, but it was built without anything visible to the user. Staging, read guards, owned deletes and crash recovery protect the data and touch many paths. Removing them would bring back destructive behaviour. From now on, every safety layer ships with something visible the owner can test, and that is why layer 3 has no native code and can be demoed first.

### The release demo

Two Macs and one shared Drive folder in Stream mode, then the same on iCloud:

1. Drop a video and a JPG on A. Both appear on B without a refresh (AC1, AC8).
2. Open the video on B. It downloads on request, with progress where the provider reports it (AC16).
3. On A the items go from "Uploading" to "Uploaded" (AC5).
4. Record on A and on B offline with the same title, then reconnect: two items, no orphan sidecar (AC11).
5. Edit the same project on both offline, then reconnect: both revisions are kept (AC12).
