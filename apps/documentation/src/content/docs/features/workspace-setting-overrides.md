---
title: Per-workspace setting overrides
description: How five settings can differ per workspace on top of an all-workspaces level, where each override is stored, why a folder's overrides need a one-time confirmation, and how the Settings page shows where each value comes from.
lastVerified: 2026-12-11
paths:
  - apps/kaipu-record/src/main/workspaces/settings-overrides.ts
  - apps/kaipu-record/src/main/workspaces/workspace-settings.ts
  - apps/kaipu-record/src/main/infrastructure/settings-store.ts
  - apps/kaipu-record/src/shared/settings-scope.ts
  - apps/kaipu-record/src/shared/types/screenshot-capture.ts
  - apps/kaipu-record/src/renderer/src/pages/settings/scope
  - apps/kaipu-record/src/renderer/src/features/watermark/use-watermark.ts
---

## What it does

A workspace can keep its own value for five settings: the "Made with Kaipu" badge, upload mode, recording
quality, export quality and screenshot copy. Every other setting, and every shortcut, is shared by the
whole app. A workspace inherits each of the five from the "All workspaces" level until it overrides
it, so a work workspace can record sharply with no badge while a personal one keeps other choices.

## How it works

1. "All workspaces" is the app's single settings file in the user data folder, in its original format.
   A user with one workspace has exactly that file and its behaviour. The effective value of a key in a
   workspace is its override when there is one, otherwise the All workspaces value. Nothing is copied.
2. Four overrides live in the workspace folder, in `.kaipu/workspace/settings.json`, so they travel
   with the folder to another Mac or a synced copy. Upload mode lives only on this machine, in a second
   file in the user data folder keyed by workspace id.
3. Main resolves everything. Every snapshot a renderer or a main listener receives (the read, the
   update response, the change broadcast) is already the effective settings of the active workspace,
   so existing readers know nothing about scopes. A workspace switch broadcasts a change. The All level
   is reachable only through the scoped read, which the Settings page uses for its rows.
4. A folder file is checked key by key with the validator the settings merge uses for that key. An
   unknown key, a key outside the four, or an invalid value is ignored (the key inherits) and never
   written back.
5. A folder's overrides apply only while the file's sha256 equals the one this Mac recorded, because
   the user chose "Use them" or because this Mac wrote the file. A new, changed or restored file is
   pending: the All values apply, and the sheet lists every valid key and value with "Use them" or
   "Ignore". A capture never waits for the answer. The folder file is read again on a switch and as a
   capture starts, and a read that takes over two seconds counts as unreadable and inactive.
6. With two or more workspaces, Settings opens with a scope selector. In a workspace scope, each
   overridable row says "Inherited from All workspaces" or "Overridden · Reset"; every other row carries
   an "App-wide" badge and edits the All value. In the All scope, a row that some workspace overrides
   says where. Upload mode sits on the Cloud page, which has its own source bar. With one workspace the
   selector is hidden, but rows read the active workspace's scoped settings, so an existing override
   still shows as "Set for this workspace" and its control edits the override.
7. "Copy to all workspaces" makes the shown value the All value and removes that key's override
   everywhere it can. It copies nothing into other folders. A workspace that is not connected,
   unreadable or pending keeps its own value and is named in the toast.

## Contracts

- **Shortcuts are never overridable.**
- **A write over a pending file is refused**, because it would activate values the user has not seen. The
  answer to the sheet names the file's sha256, and a file that changed in between is refused.
- **Upload mode never comes from a folder.** Removing a workspace keeps both override files; deleting one
  trashes its folder file and drops its machine entry. A copied folder with a new id keeps its folder
  overrides and loses the machine one.
- **The folder file sits in the `.kaipu/workspace/` subfolder**, beside the workspace identity file.
- **An older app ignores both files**, so after a downgrade every workspace runs with the All values.

## Decisions

- **Two levels with inheritance, nothing copied:** a change to the All level reaches every workspace that
  does not override the key, and the Settings page can show the source of each value. _Rejected:_ a
  "Copy to all" button per row without inheritance (copies once, so later edits drift invisibly, and it
  cannot write to an unplugged workspace), and fully per-workspace settings in the style of Obsidian
  vaults (every new workspace starts from defaults and each change is repeated). _Reopen when:_ overrides
  must follow the user to another machine without the folder.
- **Only five keys are overridable:** they affect what is written and where it goes. _Rejected:_ every
  key overridable, because shortcuts, mic, camera and the Dock policy would change on a switch with no
  visible cause and would force hardware and OS reconfiguration. _Reopen when:_ users need another key to
  differ per workspace and its effect is limited to what is written and where; a key that changes
  hardware or a hotkey reopens the whole decision.
- **Shortcuts stay app-wide:** an OS-wide hotkey must not change meaning with a state the user cannot see
  when pressing it. _Rejected:_ not stated beyond the all-keys alternative. _Reopen when:_ not stated.
- **Folder overrides live in `.kaipu/workspace/settings.json`, not in the app settings file:** the settings
  merge drops unknown keys, so an older version would erase every override on its first write, and the
  overrides would not travel with the folder. A `.kaipu/settings.json` was avoided because a customer's
  `settings.png` already owns that sidecar path. _Rejected:_ overrides inside the app settings file.
  _Reopen when:_ not stated.
- **A folder's overrides are inactive until the user confirms that exact file once on this Mac:** a valid
  value can still act (screenshot copy "auto" writes the clipboard). _Rejected:_ applying valid
  folder overrides at once. _Reopen when:_ a confirmed file still causes a surprise, or the prompt proves
  too noisy because synced folders rewrite the file often.
- **Upload mode is machine-bound:** upload consent belongs to this machine, and a received folder whose
  owner chose automatic must never start uploading here. _Rejected:_ upload mode in the folder file.
  _Reopen when:_ not stated.
- **Main resolves and consumers stay unaware:** every snapshot is effective, so the update response of an
  app-wide key returns the workspace's override value, not the All value. _Rejected:_ not stated.
  _Reopen when:_ not stated.
- **A capture binds its settings when it starts** and carries them, so a switch or edit mid-capture
  changes nothing. A screenshot carries `{ workspaceId, screenshotCopy }` through the result, the
  retained capture, the toast and the editor source. An export reads export quality when its sheet opens,
  and an upload should read upload mode for the item's workspace. _Rejected:_ not stated. _Reopen when:_
  not stated.
- **An unreachable workspace's overrides cannot be edited:** its scope is listed disabled as "Not
  connected" and both files are left as they are. _Rejected:_ not stated. _Reopen when:_ not stated.
- **The selector stays hidden with one workspace:** an owner decision. _Rejected:_ always showing it.
  _Reopen when:_ not stated.

## Gotchas

- **Known gap, not fully bound at start:** a screenshot does carry its copy policy, and the recorder
  reads the watermark when the take starts. But the watermark hook reads the badge live from the
  settings cache, and recording quality is a ref refreshed on each settings broadcast, not read at the
  take's start. A switch in the middle of a take or countdown can therefore still apply the new
  workspace's badge or quality. Making both take the value bound at start is not built.
- The upload path that reads upload mode for the item's own workspace was not located in the code, so
  that part of the capture-binding decision is unverified.
- Settings of a pending, ignored or unreadable file are read-only until the sheet is answered, and
  "Ignore" leaves the file untouched; the sheet returns only when the hash changes.
- Related: [workspaces](/features/workspaces/), [moving items between workspaces](/features/moving-items-between-workspaces/),
  [renderer settings store](/desktop/renderer-settings-store/).
