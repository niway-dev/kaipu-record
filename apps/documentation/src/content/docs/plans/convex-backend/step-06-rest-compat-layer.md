---
title: "Step 06: /api/v1 on Convex (compatibility layer)"
description: "Convex backend plan (draft, ephemeral): step-06-rest-compat-layer."
---

Repo: ~/Documents/Workspace/Personal/kaipu-record-monorepo. Depends on 03, 04, 05.

## Goal

Serve every current `/api/v1` procedure from Convex `httpAction`s with the same paths, status codes and `{data,error}` envelope, so the desktop and web clients work by changing only the base URL.

## Files

- `packages/convex-api/convex/lib/apiV1Routes.ts` (one declared route table), registered in `convex/http.ts`; `lib/session.ts` (bearer or cookie → session via Better Auth, no cookie cache, like `apps/server-hono/src/middleware/auth.ts:4-22`); `lib/csrf.ts` (port `apps/server-hono/src/middleware/csrf.ts:28-45`).
- Tests: `packages/convex-api/tests/apiV1Contract.test.ts` and a route audit like `~/Documents/Workspace/Personal/rumik-workspace/packages/convex-api/tests/agentRoutes.test.ts`.
- Living doc: `features/convex-backend.md` (Contracts section listing the routes).

## Requirements

- Routes: the 21 procedures in `apps/server-hono/src/contract/*.ts` plus `GET /api/v1/health`. Validate inputs with the same Zod schemas (import from `apps/server-hono/src/contract` into a new shared package `packages/api-contract` if needed; do not duplicate schemas).
- Headers: `Cache-Control: private, no-store` on flags; CORS as today (`apps/server-hono/src/index.ts:16-25`).
- Maintenance flag (step 03) returns 503 on every write route.
- Legacy `/recordings` routes only if the owner kept the table (commander Decisions).

## Boundaries

No client changes. server-hono stays deployed and untouched.

## Verification

Contract test runs the same request fixtures against Convex and asserts status + body shape for success and every mapped error (400/403/409/413/429/503). `bun run verify` green. Evidence: output with counts.
