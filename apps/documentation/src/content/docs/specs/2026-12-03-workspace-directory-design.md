---
title: Workspace directory — open one of your workspaces on a new machine in a few clicks
description: An optional list, kept in your Kaipu account, of the workspaces you chose to publish. On a new machine Kaipu offers "Open one of my workspaces", checks what this machine needs to reach it, and opens the existing workspace by its id instead of creating a new one. The account never owns a workspace and never grants access to anything.
---

# Workspace directory — open one of your workspaces on a new machine in a few clicks

- **Status:** proposed (2026-12-03). Nothing is implemented. Tracker:
  [NIW2-945](https://linear.app/niway/issue/NIW2-945/workspace-directory-an-optional-list-of-your-workspaces-in-your-kaipu).
- **Depends on:** the synced-workspaces work
  ([NIW2-912](https://linear.app/niway/issue/NIW2-912/synced-workspaces-a-workspace-connects-to-a-folder-in-a-cloud-account)):
  the connection model ([PR #732](https://github.com/niway-dev/kaipu-record/pull/732)),
  [ADR 0070](/architecture/decisions/0070-a-workspace-is-the-root-and-accounts-are-optional-connections/)
  ("a workspace is the root, and accounts are optional connections"), and the
  [shared library design](/specs/2026-12-03-synced-workspaces-shared-library-design/).
- **ADRs:** [the account keeps an optional directory of workspace references](/architecture/decisions/0072-the-account-keeps-an-optional-directory-of-workspace-references/) (new).

## Summary (one minute)

The owner uses Kaipu on several machines. Today each machine starts from zero: to use the same
Google Drive workspace on a second Mac, you create or add it again by hand and must remember which
folder it was. The workspace directory fixes that, and only that.

A workspace you choose to publish ("Show on my other machines", off by default) is listed in your
Kaipu account by its id, name, color and how it is connected ("Google Drive · you@company.com ·
folder1/kaipu-assets"). On another machine, signed in to the same account, **Open one of my
workspaces…** lists them, says for each one whether this machine can reach it and what is missing,
and opens it with one click when it can. It opens the **same** workspace, the one whose id is in the
folder; it never creates a new one and never links two different workspaces.

The workspace stays the centre. Its id lives in its folder and is the authority. Each machine is a
place where that workspace is connected. The account is an optional index: it owns nothing, grants
nothing, and Kaipu without an account works exactly as today. The directory shows how to set a
workspace up, not what it contains.

```mermaid
flowchart LR
  subgraph A[Laptop 1]
    W1[Workspace Work\nid w-123\nGoogle Drive folder]
  end
  subgraph Acc[Kaipu account, optional]
    E[Directory entry\nid w-123, name, color\nGoogle Drive · you@company.com · folder1/kaipu-assets\nseen on: Laptop 1]
  end
  subgraph B[Laptop 2, new]
    O[Open one of my workspaces…] --> C{Can this machine\nreach it?}
    C -->|Drive for desktop signed in\nas you@company.com| W2[Same workspace w-123\nopened from the Drive folder]
    C -->|missing| M[Says what to install\nor sign in to]
  end
  W1 -- user turns on\nShow on my other machines --> E
  E --> O
```

## What changes

| Thing                                        | Today                                              | After                                                                                   |
| -------------------------------------------- | -------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Using an existing workspace on a new machine | Add it by hand: remember the folder, pick it, wait | "Open one of my workspaces…" lists it; one click when the machine can reach it          |
| Knowing which folder or account it lives in  | In your head                                       | The entry says it: provider, account, folder                                            |
| A workspace that cannot be reached here      | You find out after picking a folder                | The list says what is missing (Drive for desktop, the account, Linux not supported yet) |
| Workspaces shown to other machines           | None                                               | Only those you publish, one switch per workspace, off by default                        |
| Using Kaipu without an account               | Works                                              | Works the same; the directory needs sign-in and is never required                       |
| Two different workspaces on two machines     | Stay two workspaces                                | Stay two workspaces; nothing links them                                                 |

## Decisions

| #   | Decision                                                                                                                                                                                                                                                                                                                                                                       | Why                                                                                                                                                               | ADR        |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| 1   | The account keeps a directory of **workspace references**, never workspaces and never machines. The workspace id in the folder stays the authority (ADR 0032).                                                                                                                                                                                                                 | Kaipu must work without an account, and the folder already carries the identity. A second identity in the account would compete with it.                          | 0072 (new) |
| 2   | Publishing is **opt-in per workspace**: "Show on my other machines", off by default, offered only when signed in. Turning it off deletes the entry on the server.                                                                                                                                                                                                              | Workspaces exist to keep work and personal apart (ADR 0032). A name published by default could show up on a work machine during a screen share.                   | 0072 (new) |
| 3   | Opening a directory entry opens the **same** workspace: the chosen folder's `identity.json` must carry the entry's id. Kaipu never mints, rewrites or links ids from the directory. A folder with another id is refused with a message.                                                                                                                                        | Linking workspaces with different ids leaves cloud assets, settings and references pointing at ids that no longer mean one thing.                                 | 0072 (new) |
| 4   | Each entry says **what this machine needs** before you pick it, and the button only opens what is reachable: "Open", "Install Google Drive for desktop and sign in as you@company.com", "Not available on Linux yet" (or Windows), "Last seen on Laptop 1: choose a copy…".                                                                                                    | The directory is not a transport. A Drive workspace on a Linux laptop or on a Mac without Drive cannot be opened, and the user must learn that before, not after. | 0072 (new) |
| 5   | "Seen on" is **informational**: an installation label (by default the machine model and OS, "MacBook Pro · macOS", never the computer name; the user may rename it, for example "Laptop 1") and a last-seen date, refreshed while a published workspace is open. Old dates read "last seen 3 months ago". There is no machine entity, no retirement and no availability claim. | The owner wants a practical setup, not an inventory. A server cannot know whether an offline machine still has the folder, so it never says it does.              | 0072 (new) |
| 6   | The directory **grants nothing**: entries are scoped by Kaipu user, a workspace id is not a permission, and two accounts may hold entries with the same id independently. Kaipu Cloud access is designed separately.                                                                                                                                                           | Discovering a workspace, reaching its Drive folder and reading its Kaipu Cloud assets are different permissions. The directory must not stand in for any.         | 0072 (new) |
| 7   | Remote entries appear **only** in "Open one of my workspaces…" and in Settings → Workspaces. Never in the rail, the switcher, the tray or the window title.                                                                                                                                                                                                                    | Keeps the disclosure surface to a screen the user opens on purpose.                                                                                               | 0072 (new) |
| 8   | Signing out leaves every local workspace untouched; the entries stay on the server for the next sign-in. Deleting the account deletes the entries.                                                                                                                                                                                                                             | The account is optional: its lifecycle must never touch a library.                                                                                                | none       |
| 9   | Everything sits behind the release flag `workspace-directory` (default off), per [analytics and flags](/desktop/analytics-and-flags/).                                                                                                                                                                                                                                         | Ships dark until the shared library layer it builds on is on main.                                                                                                | none       |
| 10  | Kaipu Cloud as a connection type is **out of this design**. It first needs cloud assets scoped by workspace on the server, which does not exist (the catalog lists by user only).                                                                                                                                                                                              | Owner's call (2026-12-03): separate design.                                                                                                                       | none       |

## Open questions

1. **Publish the provider account address?** The entry needs it to find the right Drive root
   (`GoogleDrive-<account>`). Recommendation: yes, because the user publishes on purpose and the
   entry is useless without it; it shows only in the two surfaces of decision 7. Against: it is the
   most sensitive field, and the entry could show "Google Drive · folder1/kaipu-assets" and let the
   machine try every signed-in Drive account instead. (The `seenOn` label is decided: decision 5 never sends the computer name, which often contains
   the person's name.)
2. **Product name of the feature.** Working name "workspace directory"; UI copy "Open one of my
   workspaces…" and "Show on my other machines". Owner's call.

## Out of scope

- A machine registry, device retirement or remote sign-out of a machine (session security, not this
  feature).
- Seeing what a workspace contains from another machine, or any combined view.
- Linking or merging two workspaces with different ids.
- Kaipu Cloud as a connection type, and teams.
- Moving a local-only workspace into Drive for the user (the entry only tells them where it lives).
- Windows and Linux transports for a Drive workspace ([ADR 0069](/architecture/decisions/0069-kaipu-syncs-through-the-providers-own-client-and-evicts-never-deletes/), "Kaipu syncs through the provider's own client", keeps the provider's desktop client
  as the only transport).

---

## How it works

### The entry

One row per (Kaipu user, workspace id), on our API:

| Field                      | Example                                                                                                                                                   | Notes                                                                        |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `workspaceId`              | `w-123` (the UUID in `identity.json`)                                                                                                                     | Not unique across users (decision 6)                                         |
| `name`                     | `Work`                                                                                                                                                    | Cached display name; the folder's `identity.json` wins when opened           |
| `color`, `initials`        | `blue`, `WK`                                                                                                                                              | So the entry looks like the tile the user knows                              |
| `connection`               | `{ kind: "cloud-folder", provider: "google-drive", account: "you@company.com", root: "My Drive", folder: "folder1/kaipu-assets" }` or `{ kind: "local" }` | The per-machine connection of ADR 0070, without any absolute path            |
| `seenOn`                   | `[{ installationId, label: "Laptop 1", lastSeenAt }]`                                                                                                     | Informational (decision 5); `installationId` is a random id kept in userData |
| `publishedAt`, `updatedAt` |                                                                                                                                                           |                                                                              |

No absolute path is ever sent: it names the user's home folder and differs between machines. Each
entry keeps one `connection` value (last writer wins across machines that publish or refresh the
same workspace id). Moving `connection` inside each `seenOn` entry—or restricting updates to the
original publisher—is deferred unless mixed-connection setups for one workspace become common.

### Publishing

Settings → Workspaces → a workspace → **Show on my other machines** (switch, off). Offered only
when signed in and the flag is on. Turning it on writes the entry; the entry is refreshed when the
name, color or connection changes and when the workspace is opened (the `seenOn` line of this
installation). Turning it off deletes the entry. Signing out stops the refreshes and keeps the entry.

Where "published" lives: the entry's existence on the server is the truth. Each machine caches a
`published` flag on the workspace's registry entry in userData, so Settings can show the switch
while signed out.

At every sign-in the desktop reconciles: for every workspace it has cached as published, it updates
the name, color and connection **only if the entry still exists**, and clears the cached flag if it
does not (the user unpublished it on another machine). It also removes this installation's `seenOn`
line from entries whose workspace is no longer registered here. The same update-only rule applies to
the refresh on open. Only the switch creates an entry, so no machine can re-publish a workspace the
user turned off elsewhere.

Lifecycle of an entry:

| Event on this machine                                  | What happens to the entry                                                                                                    |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| Signed out, the user wants to unpublish                | The switch stays visible, disabled, with "Sign in to remove it from your other machines". Nothing is queued while signed out |
| Renamed or recolored while signed out                  | The next sign-in pushes the current name and color of every published workspace                                              |
| Workspace removed from this machine's list             | The entry stays, because the workspace may still live elsewhere; this installation's `seenOn` line is removed                |
| Workspace deleted (folder moved to the Trash by Kaipu) | The delete dialog asks "Also remove it from your other machines?", checked by default                                        |
| Account deleted                                        | Every entry is deleted with the account                                                                                      |

### Opening on another machine

Settings → Workspaces → **+** → **Open one of my workspaces…**, shown when signed in, the flag is on
and the directory has at least one entry not already registered on this machine. Entries already
registered here are listed as "Already on this machine". Every entry has **Remove from my
account**, so an entry whose workspace is not on this machine (or on any machine any more) can be
removed from anywhere.

For each entry the dialog checks reachability locally, without reading media:

| Entry's connection | This machine                                                         | The row says                                                      | Action                                                                              |
| ------------------ | -------------------------------------------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Google Drive       | macOS, `~/Library/CloudStorage/GoogleDrive-<account>` has the folder | "Google Drive · you@company.com · folder1/kaipu-assets"           | **Open**: read `identity.json`; same id → register with the cloud-folder connection |
| Google Drive       | macOS, the account root is missing                                   | "Install Google Drive for desktop and sign in as you@company.com" | None until it appears; the dialog re-checks on focus                                |
| Google Drive       | macOS, the root exists but the folder does not (yet)                 | "Waiting for Google Drive to sync this folder"                    | Re-check on focus                                                                   |
| Google Drive       | Linux, Windows or any platform other than macOS                      | "Not available on <platform> yet"                                 | None                                                                                |
| Local              | any                                                                  | "Last seen on Laptop 1"                                           | **Choose a copy…**: pick a folder; same id → register it                            |

Opening never creates the folder, never writes `identity.json`, and switches to the workspace only
through the normal switch transaction of ADR 0032. An `identity.json` that is evicted by Drive is
read with the rules of the synced-folder safety layer (a read that waits for the download, with its
message), never treated as missing.

Entries come from the network, so the desktop treats `account`, `root` and `folder` as untrusted
before turning them into a path: `account` must match the provider's folder-name pattern, `root`
must be one of the provider's known roots, `folder` must be relative with no `..` segment, and the
resolved path (lexically, and after symlink resolution via `realpath` before reading `identity.json`)
must stay inside the provider's root. An entry that fails is shown as "This entry cannot be opened"
with Remove from my account.

### Failures this must protect against

These come from a weak-point attack on the first version of the idea (an account-level registry of
machines and their workspaces, with workspaces on different machines linked by the account).

| Failure                                                                                          | What protects against it                                                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Two workspaces with different ids linked as one; cloud assets and settings keep the old ids      | Decision 3: no linking. Open means "the folder with this id", or a refusal                                                                                                                                                                                                                                                                                                  |
| A personal workspace name shows on a work machine during a screen share                          | Decisions 2 and 7: opt-in publishing; remote entries only in two screens opened on purpose                                                                                                                                                                                                                                                                                  |
| The user picks a Drive workspace on a machine that cannot reach Drive (Linux, no Drive client)   | Decision 4: reachability is checked and said before the action                                                                                                                                                                                                                                                                                                              |
| "Exists on Laptop 1" stays true after the folder is deleted, or a reinstall duplicates a machine | Decision 5: only "last seen", no availability claim, no machine entity                                                                                                                                                                                                                                                                                                      |
| Two Kaipu accounts register the same folder id and one gains the other's Kaipu Cloud assets      | Decision 6: entries scoped by user, the id is not a permission; Kaipu Cloud designs its own access                                                                                                                                                                                                                                                                          |
| A backup copy of a folder carries the same id to a second machine                                | Accepted risk: on a second machine the id is not registered yet, so ADR 0032's copy rule (a new id only when the id is already registered on that machine) does not fire and the copy keeps the id. The directory then shows it as "seen on" both machines. It makes no claim that the contents are the same and grants nothing, so the cost is a misleading "seen on" line |
| Signing out or deleting the account touches a library                                            | Decision 8                                                                                                                                                                                                                                                                                                                                                                  |

## Layers

| #   | What it builds                                                                                                                                           | Depends on                         |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| 1   | API: the `workspace_directory_entry` table, list / upsert / delete for the signed-in user, `seenOn` refresh, deletion with the account. Behind the flag. | none                               |
| 2   | Desktop: "Show on my other machines" in Settings → Workspaces, the `installationId` in userData, refresh on open and on change.                          | layer 1; NIW2-912 connection model |
| 3   | Desktop: "Open one of my workspaces…" with the reachability check and open-by-id, UI map areas and catalog states (ADR 0046).                            | layer 2                            |
| 4   | Help page "Use the same workspace on another machine", written from what the app does.                                                                   | layer 3                            |

## Verification

- Layer 1: API tests for scoping (user A never lists user B's entries, even with the same
  `workspaceId`), upsert idempotence, delete, and purge with the account.
- Layer 2: unit tests that nothing is sent while signed out or with the switch off, that no
  absolute path is ever in the payload, and how a second machine refreshing a published workspace
  updates the entry's `connection` and `seenOn`.
- Layer 3: unit tests for each row of the reachability table; a refusal when the folder's id differs
  or when a symlink inside the provider root points outside it;
  an end-to-end run on two Macs with the same Google Drive account (the owner's machines), with
  screenshots of each row state.
