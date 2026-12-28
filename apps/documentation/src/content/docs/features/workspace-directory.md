---
title: Workspace directory
description: An opt-in list, in the Kaipu account, of the workspaces a user publishes, so another machine can open the same workspace by its id.
lastVerified: 2026-12-28
paths:
  - apps/kaipu-record/src/main/workspaces/directory-host.ts
  - apps/kaipu-record/src/main/workspaces/directory-sync.ts
  - apps/kaipu-record/src/main/workspaces/directory-entry.ts
  - apps/kaipu-record/src/main/workspaces/directory-open.ts
  - apps/kaipu-record/src/main/workspaces/directory-reachability.ts
  - apps/kaipu-record/src/main/workspaces/installation.ts
  - apps/kaipu-record/src/main/cloud/workspace-directory-client.ts
  - apps/kaipu-record/src/renderer/src/features/workspaces/directory-controls.tsx
  - apps/kaipu-record/src/renderer/src/features/workspaces/open-directory-dialog.tsx
  - apps/server-hono/src/modules/workspace-directory
  - packages/domain/src/schemas/workspace-directory.ts
  - packages/infra-db/src/repositories/workspace-directory.repository.ts
---

## What it does

A signed-in user turns on **Show on my other machines** for a workspace in Settings → Workspaces. On
another machine, **Open one of my workspaces…** lists what was published, says whether this machine
can reach each one, and opens the same [workspace](/features/workspaces/) instead of creating a new
one. The account only remembers how to reach it: it holds no captures and grants no access.

## How it works

1. An entry holds the workspace id, name, color, initials, its connection (`local`, or a cloud folder
   with provider, account address, root and relative folder) and `seenOn` lines. A line is a random
   installation id, a label and a `lastSeenAt` the server stamps.
2. The switch writes the entry (PUT). A switch of workspace, an edit, a folder change and every
   sign-in refresh it (PATCH, update-only). A 404 clears the cached `published` flag in userData.
3. At sign-in, and when the flag turns on, the desktop rebuilds that cache from the account's list,
   refreshes its entries and drops its `seenOn` line from workspaces no longer registered here.
4. The dialog checks each entry locally, without reading media. Google Drive on macOS gives **Open**,
   "install Drive and sign in" or "waiting for sync"; on other systems it is unavailable. Local
   workspaces and other providers give **Choose a copy…**.
5. Opening requires the folder's `identity.json` to carry the entry's id, registers it and runs the
   normal workspace switch. An id already registered here is only switched to.

Server keying, scoping, caps and compare-and-set are in the
[workspace directory API](/backend/workspace-directory-api/). The connection itself belongs to
[synced workspaces](/features/synced-workspaces/).

## Modes & flags

- `workspace-directory` is a release flag, off by default on every OS. The renderer resolves it and
  reports it to main; while off, nothing is shown and nothing is sent
  ([analytics and flags](/desktop/analytics-and-flags/)). The server does not evaluate it.

## Contracts

- **Only the switch creates an entry.** No refresh can re-publish a workspace turned off elsewhere.
- **No absolute path leaves the machine.** A folder that is not relative is published as `local`, and
  the API rejects absolute values.
- **Opening never creates a folder, writes `identity.json` or changes an id.**
- **Entries are untrusted input:** account, root and folder are validated, and the path must stay
  inside the provider's root.

## Decisions

- **The account keeps references; the id in the folder stays the authority:** Kaipu must work without
  an account, and a second identity would compete with the folder's. _Rejected:_ linking different
  ids as one workspace (cloud assets and settings keep the old ids) and a setup file carried between
  machines. _Reopen when:_ Kaipu Cloud defines a server-side workspace resource; the directory then
  references it.
- **Publishing is per workspace, opt-in and needs sign-in; turning it off deletes the entry:**
  workspaces exist to keep work and personal apart. _Rejected:_ publishing every workspace.
  _Reopen when:_ not stated.
- **No machine entity; `seenOn` is information only:** the server cannot know whether an offline
  machine still has the folder. The default label is the Mac model or "Windows PC"/"Linux PC", never
  the computer name, which often names the person. _Rejected:_ a registry of machines that own
  workspaces (needs reinstall and retirement handling). _Reopen when:_ users need to retire or sign
  out a lost machine.
- **The directory grants nothing:** entries are scoped to the user, and two users may hold the same
  id. _Rejected:_ treating the id as a permission. _Reopen when:_ teams need a shared list with
  membership, which becomes Kaipu Cloud's design.
- **Remote entries show only in screens opened to set a workspace up** (Settings → Workspaces and its
  dialog). _Rejected:_ rail, switcher, tray or window title, where a screen share would expose names.
  _Reopen when:_ not stated.
- **The provider account address is published:** another Mac needs it to find the right Drive root.
  _Rejected:_ omitting it and trying every signed-in Drive account. _Reopen when:_ not stated.
- **One connection per entry, last writer wins:** _Rejected:_ a connection per `seenOn` line, or
  updates only from the first publisher. _Reopen when:_ one workspace with different connections on
  different machines becomes common.

## Gotchas

- **A refresh overwrites the entry's connection with this machine's.** Opening a plain local copy of
  a Drive workspace turns the entry into `local`, and other Macs lose the one-click **Open**.
- A backup copy on a second machine keeps the same id, so it appears in `seenOn`. Nothing says the
  two folders hold the same contents.
- Nothing is queued while signed out. Changes arrive at the next sign-in, and a published switch
  stays visible but disabled.
- The path check before opening is textual: symlinks are not resolved, so the id match is the only
  guard against a link inside the Drive root that points outside it.
- A workspace that is the sync root itself (My Drive) cannot be published: its relative folder is
  empty and the API requires at least one character.
