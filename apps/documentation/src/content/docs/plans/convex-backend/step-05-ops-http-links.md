---
title: "Step 05: ops talks to the API over HTTP"
description: "Convex backend plan (draft, ephemeral): step-05-ops-http-links."
---

Repo: ~/Documents/Workspace/Personal/kaipu-record-monorepo. Depends on step 02 (contract only). Read `apps/documentation/src/content/docs/features/ops-panel.md` first.

## Goal

ops keeps its Worker, D1 and Access. Replace its two service bindings with HTTP so it can talk to Convex.

## Files

- `apps/ops/src/worker.ts`: new route `GET /api/ops/flags?userId=` authenticated by `Authorization: Bearer $OPS_API_SECRET` (constant-time compare), placed before the Access check, returning the same shape as `FlagDecisions.read` (`apps/ops/src/flag-decisions.ts:11-31`). Keep the `FlagDecisions` entrypoint until step 11 so server-hono keeps working.
- `apps/ops/src/kaipu-people.ts`: HTTP client to `$KAIPU_API_URL/ops/v1/users/*` with the same secret, selected when `KAIPU_API_URL` is set; binding otherwise.
- `apps/ops/wrangler.jsonc` vars, `.env.example`, README, `features/ops-panel.md` (decision: why HTTP + secret; Access service tokens have no email claim, `apps/ops/src/access.ts:106`).

## Boundaries

No change to Access sign-in, D1 schema or the panel UI.

## Verification

`bun run --filter ops test` with new cases: right secret 200, wrong/missing 401, Access still required on every other route. Evidence: output.
