---
title: "Synced workspaces — a workspace in a folder of your Google Drive, OneDrive or iCloud"
description: "Proposal: connect a workspace to a specific folder of a specific cloud account on this Mac; the provider's own client syncs it. Download cloud-only files with progress, see where each file is, free space by evicting, and get warned when the provider is disconnected or made a conflict copy."
---

# Synced workspaces

> **Status: 🟡 In progress** (proposed 2026-11-22). Layers 1 and 2 are built and in review; layers 3 to 7 are replaced by [part 2](/specs/2026-12-03-synced-workspaces-shared-library-design/) (see the last section). The sections below describe the first plan. Direction agreed with the owner in conversation; the design PR
> is pending the owner's go. Design:
> [Synced workspaces](/specs/2026-11-22-synced-workspaces-design/) · ADRs
> [0070](/architecture/decisions/0070-a-workspace-is-the-root-and-accounts-are-optional-connections/)
> and
> [0069](/architecture/decisions/0069-kaipu-syncs-through-the-providers-own-client-and-evicts-never-deletes/)
> · Linear [NIW2-912](https://linear.app/niway/issue/NIW2-912). Flag: `synced-workspaces`.

## Why

The workspace is where the user works. Many users already keep their files in Google Drive,
OneDrive or iCloud, often with a personal and a company account. They want captures to land in a
specific folder of a specific account, synced by the provider they already use, without Kaipu
asking for another login.

## What it adds

- **Connect a cloud folder…**: pick an account found on this Mac, then a folder in it (for example
  `folder1/kaipu-assets`). That folder becomes the workspace.
- **Cloud folder features**, a per-workspace switch under Settings → Workspaces → Connections. On for
  a workspace made with "Connect a cloud folder…", off for a folder that became synced some other
  way; a user who never turns it on never sees any provider wording.
- **Download from the cloud** for a file the provider has offloaded, with a message and progress.
- **Where each file is**: "On this Mac" or "Not downloaded" (and "Uploading"/"Uploaded" if macOS
  reports it for that provider).
- **Free up space**: asks the provider to evict a file, never deletes it.
- **Warnings** when the provider is not running and when it made a conflict copy.
- **A help page** on keeping a workspace in a cloud folder.

The safety rules for synced folders (no half-written uploads, no hard links, no implicit reads of
offloaded files) always run, with or without the switch.

## Not in it

Proxy editing (next design), team collaboration and Kaipu Cloud teams (separate design), provider
APIs, streaming, Windows.

## Layer 2 — connection model

Layer 2 implemented, validation and review in progress: per-Mac `workspaceConnections` records survive older registry writers; current paths re-derive account roots on load. Cloud folder features defaults off and gates provider labels together with `synced-workspaces`. Change folder re-detects metadata without moving content; moving outside a synced root disables features. OneDrive and Shared drives keep neutral labels. Provider connection UI and download actions belong to later layers.

A different provider/account/folder starts with features off, including an explicit relocation. Symlink aliases resolve with the bounded metadata-only realpath operation used by safety detection. An xattr-only custom mount whose account root is unknown keeps safety active and shows an unavailable features switch with an explanation; no root is invented.

## Next: one library shared by several Macs

After testing layers 1 and 2, the owner found that a synced workspace looks like a plain folder: files added on another Mac do not appear in Kaipu. They want several Macs to share one library through the same Drive folder, with the smallest version that works. Layers 3 to 7 of the first spec are replaced by [Synced workspaces, part 2](/specs/2026-12-03-synced-workspaces-shared-library-design/) and the [shared-library ADR](/architecture/decisions/0071-a-synced-workspace-is-a-shared-library-found-by-polling/): one layer that re-lists the workspace every few seconds, lists outside photos and videos read-only, and marks cloud-only items without downloading them. It also adds a "Download" action with a percentage. Upload state, a faster download and conflict handling are later improvements.
