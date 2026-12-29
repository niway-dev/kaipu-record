---
title: "Step 04: the HTTP API, discovery and env-driven limits"
description: "Convex backend plan (ephemeral): /api/v1 on Convex, /.well-known/kaipu.json and unlimited capacity."
sidebar:
  order: 4
---

**Branch:** `feat/cloud-api`, on top of `feat/cloud-storage` · **Depends on:** step 03.

## Goal

Serve today's `/api/v1` contract from Convex, publish `/.well-known/kaipu.json` so a client can learn what a
server offers before signing in, and make every limit an env flag. A server with no flags has no caps.

HTTP was chosen over the Convex client because the desktop's clients, caches and retry queues are written
against these routes. Keep paths, status codes and the `{ data, error }` envelope unless this file says
otherwise.

## 1. Contracts get a home

Create `packages/api-contract` (`@kaipu/api-contract`) and move `apps/server-hono/src/contract/*` there with
its test. Point `apps/server-hono` and `apps/web-hono/src/lib/orpc-client.ts` at it; the latter imports the
folder through a relative path today. Drop the recordings contract from the package: it is a leftover. If the
old server still needs it, leave that file in `apps/server-hono`.

## 2. Routes

Register in `apps/cloud/convex/http.ts`, in this order: auth routes, `/.well-known/kaipu.json`,
`/api/v1/*`, then JSON 404 for the prefixes `/api/` and `/ops/`. Step 06 adds the static catch-all last. The
404s matter: the web app's fallback would otherwise answer an unknown `/api` path with HTML and status 200.

| Group     | Routes                                                                                   | Port from                                                   |
| --------- | ---------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| health    | `GET /health`                                                                            | `apps/server-hono/src/index.ts`                             |
| cloud     | upload intents, confirm, cancel, list, read, download URL, delete, auto-upload exclusion | `modules/cloud/cloud.router.ts`                             |
| me        | `GET /me/entitlements`, `GET /me/storage`, `POST /me/password`, `POST /me/notices/take`  | `modules/me/me.router.ts`                                   |
| directory | list, put, patch, delete, `DELETE …/seen-on/{installationId}`                            | `modules/workspace-directory/workspace-directory.router.ts` |
| flags     | `GET /flags`                                                                             | `modules/flags/flags.router.ts`                             |

Rules for every route:

- Authenticate from the bearer or the cookie through Better Auth, with no cookie cache. Writes made with a
  cookie pass the CSRF check from step 02.
- Map domain errors with `modules/cloud/errors.ts`.
- `Cache-Control: private, no-store`.
- `GET /flags` answers `{ available: false, flags: {} }` until step 05 connects ops.

Subscriptions and entitlements get Convex repositories. An internal mutation, `subscriptions:grantManual`,
replaces `apps/server-hono/scripts/plan.ts`; run it with `convex run`.

## 3. Discovery

`GET /.well-known/kaipu.json`, public, `Cache-Control: public, max-age=300`:

```json
{
  "product": "kaipu",
  "protocolVersion": 1,
  "name": "Ana's Kaipu",
  "webUrl": "https://example-123.convex.site",
  "authMethods": { "emailPassword": true, "google": false, "passwordReset": false },
  "signup": "allowlist",
  "capabilities": { "cloudUploads": true, "workspaceDirectory": true }
}
```

- Put the Zod schema in `packages/domain/src/schemas/server-discovery.ts`. Unknown fields are ignored, so a
  newer server does not break an older app. `protocolVersion` changes only on a breaking change.
- `cloudUploads` is true only when R2 is fully configured.
- Never include the version of a dependency, the allow-list, an account count or anything about ops.

Exemplar: Rumik `packages/convex-api/convex/lib/wellKnownRoutes.ts:74` and its test.

## 4. Limits by env flag

| Flag                     | `true`                                                 | unset or `false`               |
| ------------------------ | ------------------------------------------------------ | ------------------------------ |
| `PLANS_ENFORCED`         | Entitlements come from the subscription row            | Everyone has the paid features |
| `STORAGE_QUOTA_ENFORCED` | Capacity comes from the plan (250 MB free, 15 GB paid) | No cap                         |

Any other value is an error at request time, not a silent "off". Keep plan names out of the storage code: the
plans are being redesigned.

**"No cap" is `null`, never a large number.** `capacityBytes` and `availableBytes` become `number | null`. In
JavaScript `needed > null` is `true`, so a missed comparison refuses every upload. Change, with a test each:

- `packages/domain/src/schemas/cloud-asset.ts:95-103,143-147`, `schemas/subscription.ts:54` (`cloudStorageBytes`),
  `repositories/cloud-asset.repository.ts:24`, `capacity/capacity-view.ts:47-69`
- `packages/application/src/cloud/create-upload-intent.ts:99,120`, `get-storage-usage.ts:14-19`, `fakes.ts:73`

In the web and desktop apps make only the smallest edits that keep type checks green and existing behaviour
the same; steps 07 and 09 design those screens. In particular do **not** write `?? 0`, or
`?? FREE_PLAN_BYTES`, on a value that can now be `null`.

## Boundaries

- No ops routes (step 05), no static files (step 06).
- No new endpoints beyond discovery. No versioning scheme beyond `protocolVersion`.
- `apps/server-hono` keeps its behaviour. Its capacity is always a number.

## Verification

```bash
bun run --filter @kaipu/api-contract test
bun run --filter @kaipu/domain test && bun run --filter @kaipu/application test
bun run --filter @kaipu/cloud test
bun run verify
git grep -n "server-hono/src/contract" -- 'apps/*' 'packages/*'   # no output
```

Port `workspace-directory.router.test.ts` and `upload-abuse.contract.test.ts`. Add tests for: a write with a
cookie and a foreign `Origin` (403), the same with a bearer (allowed), unknown `/api/x` (JSON 404), each flag
on, off and invalid, and an upload larger than the free plan on a server with no cap.

## Evidence

Test output. `curl` of discovery on a server with nothing configured and on one with R2 and Google. `curl` of
`/api/v1/me/storage` with and without `STORAGE_QUOTA_ENFORCED`.
