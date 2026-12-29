---
title: "Step 11: Remove the old backend"
description: "Convex backend plan (draft, ephemeral): step-11-decommission."
---

Repo: ~/Documents/Workspace/Personal/kaipu-record-monorepo. Depends on 10 and the owner's confirmation that production is validated.

## Goal

One backend left: delete server-hono, Drizzle/Neon and the service bindings.

## Files

- Delete `apps/server-hono`, `packages/infra-db`, Drizzle parts of `packages/infra-auth`, `ops`' `FlagDecisions` entrypoint and `KAIPU_USERS` binding; root scripts `db:*`, `plan` (port `plan grant|revoke|show` to a Convex internal function + CLI command first), `test:integration`; `scripts/env-pull.sh` `/database` folder; CI jobs for them.
- Update `CLAUDE.md` (architecture, Client-Server section still says Elysia), `architecture/index.mdx` invariants, living docs that cite removed paths (`paths:` must exist).

## Boundaries

Neon is not deleted by code; the owner pauses it (30-day hold).

## Verification

`bun run verify` green; `rg 'infra-db|server-hono|DATABASE_URL'` returns only history docs. Evidence: output.
