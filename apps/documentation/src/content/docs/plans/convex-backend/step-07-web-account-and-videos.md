---
title: "Step 07: account and videos on the web"
description: "Convex backend plan (ephemeral): the signed-in pages of the server's web app, with video playback."
sidebar:
  order: 7
---

**Branch:** `feat/cloud-web-account`, on top of `feat/cloud-web-sign-in` · **Depends on:** step 06.

## Goal

Someone signed in to a Kaipu server can watch their own videos, see how much space they use and manage how
they sign in. Most of this exists in `apps/web-hono`; playback and the "no cap" state are new.

## Pages

| Route              | From `apps/web-hono/src/components`                                         | Change                                      |
| ------------------ | --------------------------------------------------------------------------- | ------------------------------------------- |
| shell              | `dashboard/dashboard-shell.tsx`, `dashboard/ui.tsx`                         | Shows the server's name from discovery      |
| `/videos`          | `dashboard/recordings-page.tsx`                                             | Cursor paging; opens a video                |
| `/videos/$assetId` | new                                                                         | Player, title, date, size, download, delete |
| `/account`         | `account/{profile-section,sign-in-methods-section,verification-notice}.tsx` | Hides Google when not offered               |
| `/account/storage` | `account/storage-section.tsx`, `dashboard/storage-summary.tsx`              | Handles no cap                              |

Move with them `first-visit`, `storage-usage`, `format-bytes`, `credential-dropped-notice` and their tests.
`dashboard/ui.tsx` is 909 lines: bring only the parts these pages use, one component per file.

Leave behind the "Danger zone". Account deletion is a separate unfinished feature. Leave behind the marketing
"get started" and download blocks: a self-hosted server does not offer Kaipu's downloads.

## Playback

- `GET /api/v1/assets/{id}/download-url` gives a signed R2 address valid for 10 minutes. Use it as the `src`
  of `<video controls preload="metadata">`. R2 answers range requests, so seeking works and Convex sends no
  video bytes.
- The address can expire in the middle of a video. On an `error` event, ask for a new one once, restore
  `currentTime` and continue. A second failure shows the error state.
- Screenshots use `<img>`. Use thumbnails in the list where they exist, loaded lazily.
- `<video>` and `<img>` need no CORS. Do not add `crossorigin`: it would make CORS mandatory.
- Never put a signed address in the page URL, in storage or in a log.

## No cap

`capacityBytes: null` means unlimited: show the space used, with no bar, no percentage and no upgrade text.
`0` is a real cap, not "unlimited". Places that assume a number today:
`account/storage-section.tsx:299`, `dashboard/first-visit-welcome.tsx:52`, `dashboard/storage-summary.tsx:58`.

## States to cover

Videos: loading, empty (how to upload from the app), list, more pages, failed to load, uploads not configured on
this server. Video: loading, playing, address renewed, not found, deleting. Storage: with a cap, nearly full,
full, no cap. Sign-in methods: password only, Google only, both, Google not offered.

## Boundaries

- Only the signed-in person's own videos. No sharing, no public links, no upload from the browser.
- Reads go through the typed oRPC client from `@kaipu/api-contract`. No new API route: if one seems needed,
  stop and tell the commander.
- Deleting removes the cloud copy only. Say so in the confirmation: the file on the computer stays.

## Verification

```bash
bun run --filter @kaipu/cloud test && bun run --filter @kaipu/cloud build
bun run verify
```

Tests: null capacity in every storage component, `0` capacity, address renewal keeping the position, paging, and
that no signed address reaches the router state.

Real check on a development deployment: upload a video of at least 100 MB from the desktop app or with `curl`,
play it, seek to the middle, delete it.

## Evidence

Captures of the states above at 390 px and 1280 px, light and dark. The network panel showing `206` responses
from R2 while seeking, with the signature redacted.
