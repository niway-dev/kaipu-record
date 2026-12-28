---
title: Workspaces
description: How the desktop app keeps work and personal captures apart. A workspace is a folder that carries its own identity, one workspace is active at a time, and a switch is a transaction.
lastVerified: 2026-12-11
paths:
  - apps/kaipu-record/src/main/workspaces
  - apps/kaipu-record/src/main/library/vault-location.ts
  - apps/kaipu-record/src/main/media-workspace.ts
  - apps/kaipu-record/src/shared/types/workspaces.ts
  - apps/kaipu-record/src/renderer/src/features/workspaces
---

## What it does

A workspace is a folder of captures with its own tags, sidecars and edit projects. The goal is
separation: a shared screen showing the Library, a folder sent to someone, or a cloud listing must
never reveal the captures of the other workspace. Exactly one workspace is active. The Library, the
editors, tags and every new capture work on it alone, and there is no combined view and no
destination picker per capture.

The user-facing word is workspace; "vault" survives only in code identifiers (see the
[library vault](/desktop/library-vault/)). Per-workspace setting overrides and moving items between
workspaces have their own docs: [workspace setting overrides](/features/workspace-setting-overrides/)
and [moving items between workspaces](/features/moving-items-between-workspaces/).

## How it works

1. The workspace's identity (`version`, a UUID `id`, a name, `createdAt`, a colour from the tag
   palette and optional initials) lives in `.kaipu/workspace/identity.json` inside the folder. The
   userData preferences hold the list of workspaces this machine knows (id, path, cached name) and
   the `activeId`, plus the one-time hint flag.
2. Adding a folder with "Use an existing folder" never creates the folder. A folder that already has
   `.kaipu/` is adopted: its identity is reused, or written when missing. The library that exists at
   the first launch after the upgrade becomes the first workspace, named "Default workspace".
   "New workspace" is the one case that creates a folder, a single `Kaipu Record - <name>` next to
   the Default workspace's, refused when it exists and is not empty. A copy of a registered folder
   gets a new id.
3. The navigation rail shows a tile per workspace and a "+" tile, the status bar shows a chip, and a
   dismissible hint shows once. All of this appears even with one workspace. The Settings scope
   selector, the tray submenu and the window-title prefix wait for a second one.
4. Every item-scoped call and every tag-registry call carries the `workspaceId` and the workspace
   generation it was made under. Main runs it inside a per-workspace gate only when both match the
   active workspace, and binds the resolved folder once for the whole operation. A stale call
   returns `stale-workspace` and writes nothing. The `kaipu-media://` URLs carry the workspace id
   too, so a URL cached before a switch cannot resolve an item with the same id in another folder.
5. A switch is refused while a writer is busy (a recording, an export, a GIF or screenshot save, a
   move). Otherwise it runs as a transaction: every window prepares (editors flush pending saves and
   an unsaved editor asks Save, Discard or Cancel; the screenshot editor, the video editor and the
   item detail close; caches and list queries clear), the gate closes and drains running calls, the
   active id is persisted, pending quiet-capture toasts are dismissed with their retained bytes,
   and the generation bumps. Renderers then reload their lists. A step that fails leaves the old
   workspace active. "Change folder" for the active workspace uses the same transaction.
6. A screenshot capture resolves the active workspace once and carries that id, with the settings
   policy it started with, through the retained bytes, the toast, its Save and Annotate actions and
   the editor source. An action that arrives after a switch writes nothing.
7. A workspace whose folder cannot be reached is listed as unavailable. It cannot be switched to or
   receive a move and is never replaced silently. Its reason is missing, unreadable or a different
   workspace at that path. Startup recovery of stranded takes runs for every available workspace.

## Contracts

- **`vaultDirectory` is still written on every switch**, set to the active path, so an older version
  opens the workspace that was active. An older version that changes the folder writes only that key
  and keeps the `workspaces` key, so the next launch of this version adopts the folder and makes it
  active.
- **The identity sits in a subfolder no media stem can address**, so a customer's `workspace.png`
  keeps its own sidecar and a downgrade cannot delete the identity.

## Decisions

- **A workspace is an existing folder with its identity inside it:** a renamed or moved folder, a
  drive mounted under another name or a second machine stay the same workspace. _Rejected:_ the path
  as identity (a copy cannot be told from a move), `.kaipu/workspace.json` with a reserved-stem guard
  (collides with a customer's `workspace.png` sidecar, and an older app has no guard), and a registry
  inside each folder only (the app cannot discover folders it does not know). _Reopen when:_ not
  stated.
- **The list and the active id live in userData:** something on the machine must list the folders,
  and the old `vaultDirectory` already lives there. _Rejected:_ a registry only inside the folders.
  _Reopen when:_ the list must follow the user to another machine. (Narrowed by
  [ADR 0072](/architecture/decisions/0072-the-account-keeps-an-optional-directory-of-workspace-references/):
  a workspace the user publishes may be offered on another machine, while the list itself stays per
  machine and never syncs automatically.)
- **Exactly one workspace is active and new captures always land in it:** the other workspace is not
  loaded at all, which is stronger than a filter. _Rejected:_ one combined Library with a workspace
  filter (a cleared filter, a search that ignores it or one buggy query shows everything on a shared
  screen), an "All workspaces" Library, and a destination picker on every capture (one more decision
  per capture, and a wrong click is the leak; quiet capture has no place to ask). _Reopen when:_
  users need to see two workspaces at once, or captures must be routed automatically by app, window
  or schedule.
- **Visible from the first launch with one workspace:** the tile, chip and hint teach that workspaces
  exist. _Rejected:_ hiding it until a second one exists.
- **Item calls carry workspace and generation, and a switch is a transaction:** this makes "one
  active workspace" true for an editor already open. _Rejected:_ a flag.
- **A capture is bound to a workspace when it starts:** a delayed toast click can never land in the
  new workspace. A quiet capture is copy-only, so its pixels are already on the clipboard when the
  bytes are dropped. _Rejected:_ resolving the folder when the action runs. _Reopen when:_ captures
  must be routed automatically.
- **An unreachable workspace is unavailable, never replaced:** if the active one becomes unavailable,
  captures are refused with a message and do not fall back to another workspace. _Rejected:_ a
  silent fallback, which would put work captures in a personal folder.
- **Workspaces share one app profile:** settings, the signed-in account and shortcuts stay together.
  _Rejected:_ a separate userData per workspace like browser profiles (splits those and needs a
  relaunch to switch). _Reopen when:_ a Kaipu Cloud account or shortcuts per workspace are wanted.
- **(Not built) A workspace in a sync-provider folder (Drive, OneDrive, iCloud):** the design detects
  it by path, keeps scratch files outside the folder, shows an evicted file as "in the cloud" and
  never downloads it by showing it. None of that exists; the folder picker only mentions Drive and
  OneDrive as folders to adopt. A synced folder open on two Macs would be "same folder, no locking".
  _Reopen when:_ real sharing is needed.
- **(Not built) The cloud catalog stays per account, each asset records its `workspaceId`:** no cloud
  asset carries a workspace today, no Library hides cloud entries of other workspaces, and there is
  no "Assign to workspace" for orphan entries. The design would never assign them automatically,
  which would be the leak. Tag sync, when built, must merge per workspace. _Reopen when:_ desktop
  upload ships.

## Gotchas

- A switch prepares the windows before the gate closes, because a pending save is an item-scoped
  call that must still reach the old folder. A take that starts while a window asks about unsaved
  work is caught by a second busy check and refuses the switch.
- Only the screenshot capture path is verified to carry the workspace id from start to save. Other
  writers bind their folder when they start, per the design, but this was not re-read for each.
- Drag-copy cleanup at startup was designed to cover every workspace; only stranded-take recovery
  was verified to.
