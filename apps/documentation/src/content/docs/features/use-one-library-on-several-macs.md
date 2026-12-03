---
title: Use one library on several Macs
description: How a Kaipu library kept in a synced folder (Google Drive, iCloud Drive, Dropbox) works on more than one Mac, and what to expect.
---

> Status: 🟡 In progress. Shown behind the `synced-workspaces` flag. See the
> [shared-library design](../specs/2026-12-03-synced-workspaces-shared-library-design/) and
> [ADR 0071](../architecture/decisions/0071-a-synced-workspace-is-a-shared-library-found-by-polling/).

A workspace kept in a folder that your cloud provider syncs is one library. Every Mac that adds
that folder as a workspace sees the same items.

## What to expect

- **Edit on one Mac at a time.** If two Macs save the same project, the last save wins, or the
  provider keeps a conflict copy that Kaipu shows as a separate item. Shared files such as
  `.kaipu/tags.json` behave the same way.
- **Files appear after the provider finishes uploading.** Kaipu looks at the folder about every
  15 seconds and when you return to the window. A new recording shows up on another Mac once your
  provider has delivered it, not before. While the provider is slow, the Library header says
  "Checking the folder…" and keeps the list you already have.
- **Keep the folder on your Mac in Stream mode if you like.** Items whose files are only in the
  cloud show a cloud icon. Opening one asks you to **Download** it first; Kaipu never downloads
  a file just to list it.
- **Photos and videos that Kaipu did not create** are listed read-only as "Not in the library
  yet". They cannot be opened or edited until a later "Add to library".
- **Adding the folder on a second Mac:** wait until your provider shows the folder as fully
  synced, then add it as a workspace. Adding it too early can look like an empty folder.
