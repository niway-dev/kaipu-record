---
title: "Step 09: Desktop server profiles"
description: "Convex backend plan (draft, ephemeral): step-09-desktop-server-profiles."
---

Repo: ~/Documents/Workspace/Personal/kaipu-record-monorepo. Reference: ~/Documents/Workspace/Personal/rumik-workspace. Depends on 07 (parallel with 08).

## Goal

The desktop app can switch between Kaipu Cloud and any other Kaipu deployment at runtime.

## Files

- `apps/kaipu-record/src/main/servers/`: registry (profiles in userData, default "Kaipu Cloud" seeded from `MAIN_VITE_SERVER_URL`), discovery client for `/.well-known/kaipu.json` (validate, 5-min cache, downgrade a "cloud" claim from a non-Kaipu origin), active profile.
- Replace the fixed `serverUrl` passed from `apps/kaipu-record/src/main/index.ts:1038-1343` with the active profile's URL; on switch, stop the transfer queue, swap clients, restart.
- Scope local state by `(serverId, userId)`: `auth.enc` (one per profile), `ops-flags.json`, catalog cache, `TransferStore`, workspace `publishedBy` (`src/main/workspaces/registry.ts:76,1090`), trash `cloud.userId` (`src/main/library/vault-trash.ts:272,994`). Existing data migrates to the default profile's serverId.
- Renderer: Settings → Server: current server, "Add server" (paste URL → probe → confirm), switch, remove. UI map + catalog states.
- Living doc: `features/server-profiles.md`; update `features/cloud-transfers.md`.

## Exemplars

`~/Documents/Workspace/Personal/rumik-workspace/apps/desktop-tauri/src/lib/server-registry.ts:13,184-195`, `~/Documents/Workspace/Personal/rumik-workspace/packages/application/src/byoc/deploymentIdentity.ts:99,211,337`.

## Boundaries

One active server at a time (no simultaneous accounts). No server-side changes.

## Verification

Unit tests: registry, discovery validation, scoping (an item owned on server A is never deleted while signed in to server B). UI captures: server settings, add-server probe, upload against a second (dev) deployment. `bun run verify` and the desktop suite green.
