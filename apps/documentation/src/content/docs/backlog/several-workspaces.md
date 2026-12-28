---
title: "Several workspaces — separate libraries for work and personal"
description: "Proposal: keep several workspaces (folders with Kaipu files), one active at a time and switched from the rail, so work captures never mix with personal ones; per-workspace setting overrides; synced folders; move an item between workspaces; an additive, downgrade-safe migration."
---

# Several workspaces

> **Status: 🔵 Proposed** (2026-10-30). Design approved in conversation with the owner in
> three rounds; round 3 (2026-10-30) closed every open question. The spec is written; nothing is
> implemented. Design:
> [Several workspaces](/specs/2026-10-29-several-workspaces-design/) · Decisions in
> [Workspaces](/features/workspaces/),
> [moving items between workspaces](/features/moving-items-between-workspaces/) and
> [workspace setting overrides](/features/workspace-setting-overrides/) · Linear
> [NIW2-370](https://linear.app/niway/issue/NIW2-370). The dependencies NIW2-394 (#410) and
> NIW2-398 (#412) are merged.
>
> **Part 1b (NIW2-599, 🟢 Ready to validate):** "New workspace…" dialog (name, color, a new folder
> `Kaipu Record — <name>` next to the Default workspace's, or "Use an existing folder…"), editing a
> workspace's name and color from Settings → Workspaces, and the Default workspace in Kaipu's
> brand color `#F6055C`. The folder is only ever shown as text; it changes through **Change
> folder…**, which opens the native folder picker and _relocates_ the workspace: it points it at
> the folder where it now lives (moved in Finder, put in a Google Drive folder, a drive that
> mounts elsewhere) and never moves or copies files. It is refused for a folder that is not this
> workspace's (another identity, Kaipu items with no identity, an empty or plain folder, a folder
> already registered), and while a recording or export runs; the active workspace goes through the
> switch transaction.
>
> **Part 2 (NIW2-600, 🟡 In progress, stacked on #478):** "Move to" for local folders. The
> mover (same drive: a hard link; another drive: copy, sha256, then delete; a journal that
> heals a move the app died in), the "IN · Work ▾" chip in both editors and on the item page,
> the Library's "⋯" menu and select mode with "N selected · Move to ▸", the exports question
> and the result toast. Not in it: synced folders and cloud-only items (part 4).
>
> **Part 3 (NIW2-601, 🟡 In progress, stacked on #479):** per-workspace settings with inheritance
> ([workspace setting overrides](/features/workspace-setting-overrides/)). Five overridable
> keys, effective snapshots everywhere, a capture that keeps the settings it started with, the
> confirmation of a folder's own settings file by its sha256, and the Settings UI ("Settings for",
> the blue dot, "Set for Work" / "Same as default", Copy to all workspaces, Reset). Deviations
> from the design mock are listed in the PR: the mock also scopes the countdown, the mic and the
> camera; [workspace setting overrides](/features/workspace-setting-overrides/) keeps them app-wide. Part 4 (cloud) is still to build.

## Why

The owner records for work and for personal use. A leak of the work Library (a shared screen,
a folder sent to someone, a cloud listing) must never include personal captures, and the
reverse. Kaipu has paying customers, so the upgrade must change nothing they see and risk
nothing they have.

## What it adds

- **Workspaces**: any existing folder becomes one. Kaipu writes `.kaipu/workspace/identity.json` (id,
  name, color, initials) in a subfolder that no media file's sidecar can address (a customer's
  `workspace.png` already owns `.kaipu/workspace.json`), and a folder that already has Kaipu
  files is adopted.
- **Workspaces are visible from the first launch, even with one.** The existing library becomes
  a workspace named "Default workspace". The rail shows its tile and a "+" tile, the status bar
  shows the chip, and a one-time dismissible hint ("New: workspaces — keep work and personal
  captures apart") points at the rail. Menus offer "Move to ▸ New workspace…" when no other
  workspace exists.
- **One active workspace**, switched with one click on its tile in the navigation rail, and
  named in the status bar, the window title and the tray (captures start without the main
  window). ⌘1…⌘n switch while the window is focused. The Library, editors, tags and new
  captures use it. Switching is locked while anything is being written, and is a transaction:
  editors flush and close, pending toasts are dropped, and main rejects calls from the old
  workspace.
- **"Saving to Work" everywhere a capture lands**: Record page (the line "Recording to Work ·
  Switch" replaces "Ready to record"), control bar (hidden when the bar is in the video), capture
  panel and overlay, export sheet, and the toast ("Saved to Work", a label with no move control).
- **Settings → Workspaces** replaces Settings → Files: add, rename (name, color, initials), show
  in Finder, remove from list, delete (Kaipu's files to the Trash; media never touched), and
  "Assign to workspace…" for cloud items that belong to no workspace on this Mac.
- **Move to** from a new "⋯" menu on Library cards and rows, the item page and both editors. It
  keeps the item's identity, remaps tags by name, adds a suffix on a name collision, removes the
  item's drag copies from the source, serializes with the editor's saves, and survives a crash
  (recovery checks both media files and rolls forward; it never deletes a target because a
  journal says `copying`). A recording with exports in the same workspace suggests "Move all 3"
  or "Move only the recording".
- **Select mode in the Library** (it has no selection model today): checkboxes, shift-click
  range, and a bottom bar "N selected · Move to ▸". Moves run one after another with an
  aggregate progress and a per-item failure list; a failure does not stop the rest, and a
  group is not a transaction.
- **Per-workspace settings**, in the first release of workspaces: five keys (badge, upload
  mode, recording quality, export quality, screenshot copy) can be overridden per workspace and
  inherit from "All workspaces" otherwise. Shortcuts are always global. Every settings snapshot
  is the effective one of the active workspace, a capture keeps the policy it started with
  (also in the editor that opens after a failed save), and overrides in a folder this Mac did
  not write stay inactive until the user confirms them once ("Use them / Ignore"). With one
  workspace the scope selector is hidden, but a row set by an override still shows it and can
  reset it.
- **Synced folders**: a workspace may live in Google Drive, OneDrive or iCloud Drive. Kaipu
  labels it, keeps its scratch files outside it, always copies and verifies when a move
  touches it, and shows offloaded files as "In the cloud". Drawing the Library never
  downloads one: an evicted file or an evicted thumbnail gets no image URL, and the media
  protocol refuses it.
- **Cloud**: each cloud asset records its workspace on the server, and a Library hides the
  other workspaces' cloud items.
- **No combined Library view.** "All workspaces" exists only as the Settings scope for
  defaults.

## Before implementation

- Linear [NIW2-568](https://linear.app/niway/issue/NIW2-568), sidecar read hardening, lands
  first. It is hardened, not guaranteed: a read can still fail, and a failed read must never be
  mistaken for a missing sidecar.
- A short spike on the unverified File Provider behaviours listed in the spec (hard links,
  renames into a provider folder, offline reads of evicted files, the eviction heuristic,
  iCloud Desktop & Documents, conflict-copy names). A separate spike fills them in.
- The tag sync design (Not built; see the [tags design spec](/specs/2026-10-13-tags-as-entities-design/))
  needs an amendment so sync is scoped per workspace before NIW2-368 is built.
- Server work (`cloud_asset.workspace_id` nullable, `PUT /assets/{assetId}/workspace`) should
  land before or with the first desktop upload, so no cloud row exists without a workspace.

There are no open design questions: the owner's answers of 2026-10-30 are decisions 19–25 in
the spec.
