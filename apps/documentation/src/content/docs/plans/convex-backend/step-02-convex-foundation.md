---
title: "Step 02: Convex package, schema and auth"
description: "Convex backend plan (draft, ephemeral): step-02-convex-foundation."
---

Repo: ~/Documents/Workspace/Personal/kaipu-record-monorepo. Reference: ~/Documents/Workspace/Personal/rumik-workspace. Read `commander.md` Decisions and the step-01 spike doc first.

## Goal

Create `packages/convex-api` with the full data model and Better Auth running inside Convex, compatible with existing passwords and the shipped desktop auth flow. Nothing is wired to clients yet.

## Files

- `packages/convex-api/`: `package.json` (scripts `dev`, `dev:setup`, `deploy`, `test`), `convex/convex.config.ts` (`app.use(betterAuth)`), `convex/schema.ts`, `convex/auth.config.ts`, `convex/auth.ts`, `convex/http.ts` (auth routes only), `convex/lib/authEnv.ts`, `convex/lib/password.ts`, `convex/lib/accountLinking.ts`, `convex/lib/authRateLimit.ts`, `convex/lib/clientIp.ts`, `convex/crons.ts` (empty registry), `vitest.config.ts`, `tests/helpers.ts`.
- Root `package.json`/turbo wiring; `convex` pinned in the catalog (singleton, see Rumik ci-and-release gotcha).
- Living doc: `apps/documentation/src/content/docs/features/convex-backend.md`.

## Requirements

- Schema mirrors the 8 non-auth tables in `packages/infra-db/src/schema/` (subscription, recording if kept, cloud_asset, cloud_revision, cloud_storage_account, cloud_control, cloud_purge, workspace_directory_entry), keyed by `kaipuUserId` (string), with indexes for every query the repositories in `packages/infra-db/src/repositories/` run. Add `store` on revisions. File names camelCase.
- Better Auth: email/password with the ported scrypt hooks; Google optional (only when both env vars set, `prompt: select_account`, `disableIdTokenSignIn`); `bearer({requireSignature:true})`, `liveSession` (port `apps/server-hono/src/lib/live-session.ts`), `@better-auth/electron` (port `apps/server-hono/src/lib/desktop-auth.ts`), `customSession`; trusted origins as today plus the deployment's own site.
- Account-linking pre-hijack guard ported from `apps/server-hono/src/lib/account-linking.ts:196-255`, including the credential-dropped notice.
- `kaipuUserId`: set on user create (generated) and preserved on import; `triggers.user.onDelete` enqueues a `cloud_purge` row (replaces Postgres cascade).
- Rate limits per route as in `packages/infra-auth/src/config/base-config.ts:48-77`. Client IP: trusted header `x-kaipu-client-ip` only when `x-kaipu-proxy-secret` equals env `PROXY_SHARED_SECRET`; else last `x-forwarded-for` hop (port `~/Documents/Workspace/Personal/rumik-workspace/packages/convex-api/convex/lib/authRateLimit.ts:48`).
- Proxy headers: accept `x-better-auth-forwarded-host/-proto` (see `~/Documents/Workspace/Personal/rumik-workspace/.../create-client.ts:186`).
- `requireAuthEnv` fails closed except for the optionsOnly registration (`~/Documents/Workspace/Personal/rumik-workspace/packages/convex-api/convex/lib/authEnv.ts:42`).

## Exemplars

- `~/Documents/Workspace/Personal/rumik-workspace/packages/convex-api/convex/auth.ts:29,87-176`; `~/Documents/Workspace/Personal/rumik-workspace/packages/convex-api/tests/helpers.ts:9-38`; `~/Documents/Workspace/Personal/rumik-workspace/packages/convex-api/tests/desktopAuth.test.ts:1-18`.

## Boundaries

Do not touch apps/server-hono, apps/web-hono, apps/kaipu-record, apps/ops. No storage, no /api/v1 routes (steps 03–06).

## Verification

- `bun run --filter @kaipu/convex-api test` green with tests for: old Node-made hash verifies; sign-up/sign-in; electron token exchange; bearer session; account-linking guard drops an unverified credential and writes the notice; rate limit buckets by trusted IP; onDelete enqueues purge.
- `bun run check-types` and `bun run verify` green.
- Evidence: test output with counts.
