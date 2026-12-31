---
title: "Step 10: choose the server in the desktop app"
description: "Convex backend plan (ephemeral): server profiles with isolated sessions, queues and caches."
sidebar:
  order: 10
---

**Branch:** `feat/desktop-server-profiles`, on top of `feat/desktop-loopback-sign-in` · **Depends on:** step 08.

## Goal

A person can add their own Kaipu server by its address, switch to it and come back to Kaipu Cloud. Nothing from one
server ever reaches another: not the session, not a queued upload, not a cached list, not a flag.

## Model

`userData/servers.json`, readable only by the user (`0600`), written atomically:

```json
{
  "version": 1,
  "active": "https://example-123.convex.site",
  "servers": [
    { "origin": "https://example-123.convex.site", "name": "Ana's Kaipu", "addedAt": "2027-01-10T12:00:00Z" }
  ]
}
```

- The **origin** is the identity. Kaipu Cloud is built in from `MAIN_VITE_SERVER_URL`: always listed, never written to the
  file, never removable. A missing or damaged file means Kaipu Cloud, and the damaged file is kept aside.
- **One active server per run.** The session, transfer service, catalog cache, directory sync and flags are created once
  at launch (`main/index.ts:1038-1152`), so switching writes `active` and restarts through the existing
  `requestRelaunchOnQuit()` and `app.quit()`. A recording or an export asks first, as Admin mode does today.

## Isolation

Give each server a folder, `userData/servers/<key>/`, where `<key>` is the first 16 hex characters of the SHA-256 of its
origin. Kaipu Cloud uses the same rule: there are no users, so old files are not migrated.

| Data          | Today                                                                             | Then                         |
| ------------- | --------------------------------------------------------------------------------- | ---------------------------- |
| Session       | `userData/auth.enc` (`infrastructure/auth-store.ts:22`)                           | `<server>/auth.enc`          |
| Upload queue  | `userData/cloud-transfers/<userId>.json` (`cloud/transfers/transfer-store.ts:23`) | `<server>/cloud-transfers/…` |
| Catalog cache | `userData/cloud/<userId>/catalog.json` (`cloud/catalog-cache.ts:26`)              | `<server>/cloud/…`           |
| Flags         | `userData/ops-flags.json` (`main/index.ts:1043`)                                  | `<server>/ops-flags.json`    |

The stores already take a directory, so pass the server's folder. `auth-store.ts` reads `app.getPath("userData")` itself;
give it the folder too. Settings, the library, models and the device id stay shared.

Library items keep their recorded `publishedBy` user id. Ids are random per server, and
`main/cloud/trash-cloud-delete.ts` already waits, without a request, when the signed-in user is not the owner. Add a test
for it. An item uploaded to another server shows "Uploaded to another account or server".

## Adding a server

1. Normalise: add `https://` if missing; keep only the origin. Refuse a user name, a path other than `/`, a query and a
   fragment. `http` only for `localhost` and `127.0.0.1`. Exemplar: Rumik `packages/application/src/byoc/origin.ts:28`.
2. `GET /.well-known/kaipu.json`: 5 s limit, 64 KB limit, no cookies or bearer. A redirect to another origin is refused, and
   the message names that origin.
3. Validate with the schema from step 04. Check `product` and `protocolVersion`.
4. Show the name and the address, and warn: "This server's owner can see everything you upload to it."
5. Save, then offer to switch now.

Never send a bearer to an origin other than the one that issued it. Build the client's base address and choose its session
file from the same profile object, so they cannot disagree.

## Behaviour that depends on the server

- **Uploads.** The `cloud-uploads` release flag is off by default and turned on from Kaipu's PostHog, so on other servers
  uploads would never appear. On a server that is not Kaipu Cloud, `capabilities.cloudUploads` decides alone. On Kaipu Cloud
  the flag still decides. Put that rule in one function used by `main/cloud/transfers/flag.ts` and the renderer. Kaipu Cloud
  must also not offer uploads when the capability is off.
- **Admin mode and ops flags** come from the active server. One that answers `available: false` changes nothing.
- **Analytics.** Never send the origin, name or account id of another server. Events may carry
  `server_kind: "kaipu-cloud" | "custom"`. The diagnostics setting still turns everything off.
- **Links** to billing, plans and the account use the active server's `webUrl`. Hide billing on servers that are not Kaipu
  Cloud. Legal links keep pointing to `kaipu.app` only for Kaipu Cloud.

## Screens

A "Server" section in Settings: the active server, the list, "Add a server", "Switch", "Remove". Removing signs out there
(best effort), deletes its folder and never touches the library. Warn when uploads are still queued. The sign-in page shows
which server it signs in to, with a link to change it.

States: only Kaipu Cloud; several; adding (checking, not a Kaipu server, newer protocol, no connection, already added);
switch confirmation; active server unreachable; remove with queued uploads. Follow the UI map rule for each.

## Boundaries

- No two servers at once, no moving items between servers, no server list synced between computers.
- No new route on the server. No certificate exceptions.
- `src/shared/**` must not import a value from a workspace package.

## Verification

```bash
bun run --filter kaipu-record test && bun run --filter kaipu-record check-types
git grep -n "MAIN_VITE_SERVER_URL" -- apps/kaipu-record/src   # only the built-in profile and env types
bun run verify
```

Tests: address normalisation, redirect to another origin, oversized answer, damaged file, folder isolation (sign in on A,
switch to B, no request carries A's token), a queued upload on A that stays when B is active and resumes on return, the
uploads rule on both kinds of server, and no origin in analytics.

## Evidence

A video: add a server, switch, sign in, upload, return to Kaipu Cloud and find its session intact. Captures of every
state. Test output.
