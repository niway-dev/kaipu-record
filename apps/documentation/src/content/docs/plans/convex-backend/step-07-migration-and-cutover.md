---
title: "Step 07: Data migration and Kaipu Cloud cutover"
description: "Convex backend plan (draft, ephemeral): step-07-migration-and-cutover."
---

Repo: ~/Documents/Workspace/Personal/kaipu-record-monorepo. Depends on 06. The owner runs the cutover; the builder delivers code and runbook.

## Goal

Move Kaipu Cloud's data from Neon to the Convex prod deployment and route all traffic there, with old desktop builds still working.

## Files

- `scripts/migrate-neon-to-convex.ts`: reads Neon (read-only), writes through internal Convex import mutations (`packages/convex-api/convex/migration.ts`, callable only with the deploy key). Idempotent (upsert by legacy id), `--dry-run` default, `--apply` explicit; prints counts per table before/after. Users keep `kaipuUserId` = Postgres id; accounts keep password hashes and encrypted tokens; sessions, verification and rate_limit are NOT migrated.
- `apps/api-proxy/` (new Worker on `api.kaipu.app`, replacing server-hono's route at cutover): forwards `/api/*` to `<prod>.convex.site` with `x-better-auth-forwarded-host/-proto`, `x-kaipu-client-ip` from `cf-connecting-ip` and `x-kaipu-proxy-secret`.
- `packages/infra-cloudflare/src/proxy-handler.ts` + `apps/web-hono`: proxy to Convex (no service binding) with the same headers; `apps/web-hono/wrangler.jsonc` drops `API_SERVICE`.
- `.github/workflows`: deploy Convex before Workers (Rumik `deploy-production.yml` order).
- Runbook: `apps/documentation/src/content/docs/deployment/convex-cutover.md` — maintenance on (server-hono writes 503 via `cloud_control` + a maintenance env), final dry-run, apply, verify counts, switch DNS/routes to `api-proxy`, maintenance off on Convex, smoke tests, rollback (point routes back to server-hono; Neon untouched).

## Exemplars

`~/Documents/Workspace/Personal/rumik-workspace/.github/workflows/deploy-production.yml:141-163`, `~/Documents/Workspace/Personal/rumik-workspace/scripts/env-sync-convex-prod.ts`, `packages/infra-cloudflare/src/proxy-handler.ts:33`.

## Boundaries

No desktop code changes. Never write to Neon. Never run `--apply` against prod (the owner does).

## Verification

- Dry-run against a Neon branch or a local copy into the Convex dev deployment: counts match; a migrated user signs in with the old password; a migrated asset lists and its download URL returns 200 from R2.
- An old desktop build (current `main` before step 09) against `api-proxy` in dev: sign in, list, upload, download.
- Evidence: dry-run report and the smoke-test output.
