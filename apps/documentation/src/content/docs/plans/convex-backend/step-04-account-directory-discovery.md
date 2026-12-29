---
title: "Step 04: Account, workspace directory, flags and discovery on Convex"
description: "Convex backend plan (draft, ephemeral): step-04-account-directory-discovery."
---

Repo: ~/Documents/Workspace/Personal/kaipu-record-monorepo. Reference: ~/Documents/Workspace/Personal/rumik-workspace. Depends on step 02.

## Goal

Port `me` (entitlements, storage, password, notices), workspace directory, user directory (for ops), flags client, and add `/.well-known/kaipu.json`.

## Files

- `packages/convex-api/convex/me.ts`, `workspaceDirectory.ts`, `flags.ts`, `lib/opsClient.ts`, `lib/wellKnownRoutes.ts`, `lib/opsRoutes.ts` (`/ops/v1/users/by-email`, `/ops/v1/users/by-ids`, bearer `OPS_API_SECRET`), registered in `convex/http.ts`.
- `packages/domain/src/deployment/` (identity types, `sanitizeLogoUrl`, `resolveDisplayMode`) ported from Rumik.
- Living docs: update `features/workspace-directory.md`, `features/admin-mode.md`, `features/pro-mode.md`; new section in `features/convex-backend.md`.

## Requirements

- Entitlements as `apps/server-hono/src/modules/me/me.router.ts:26-49`; `admin` from `ADMIN_USER_IDS` matched on `kaipuUserId`. setPassword 409 if a password exists; notices/take reads-and-deletes.
- Workspace directory: same limits and 409 as `apps/server-hono/src/contract/workspace-directory.contract.ts`.
- Flags: action that calls ops over HTTPS (`OPS_FLAGS_URL` + `OPS_API_SECRET`), caches 60 s, fails to `available:false`; when `OPS_FLAGS_URL` unset (self-hosted) returns env defaults.
- `kaipu.json`: name, logoUrl (same-origin only), mode (`cloud` only if `KAIPU_INSTANCE_MODE=cloud`), authMethods, signup, protocolVersion `1`, storage `{ kind: "s3" }`; CORS `*`, max-age 300, no DB reads.

## Exemplars

`~/Documents/Workspace/Personal/rumik-workspace/packages/convex-api/convex/lib/wellKnownRoutes.ts:30-139`, `~/Documents/Workspace/Personal/rumik-workspace/packages/domain/src/deployment/index.ts`, `~/Documents/Workspace/Personal/rumik-workspace/packages/convex-api/tests/wellKnownRoutes.test.ts`, `apps/server-hono/src/user-directory.ts:15-30`.

## Boundaries

No /api/v1 routes (step 06). Do not edit apps/ops (step 05).

## Verification

Tests for each function and route (ops routes reject a wrong secret). `bun run verify` green. Evidence: output with counts.
