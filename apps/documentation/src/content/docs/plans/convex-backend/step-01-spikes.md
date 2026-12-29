---
title: "Step 01: Spikes before building"
description: "Convex backend plan (draft, ephemeral): step-01-spikes."
---

Repo: ~/Documents/Workspace/Personal/kaipu-record-monorepo. Reference: ~/Documents/Workspace/Personal/rumik-workspace (read-only). Read `commander.md` Decisions first.

## Goal

Answer the unknowns that would change later steps, with measured results, before anyone writes production code.

## Questions (each answered with evidence)

1. **Better Auth inside Convex for the desktop:** in a throwaway Convex dev deployment with `@convex-dev/better-auth`, do `@better-auth/electron` (`/electron/token`, `/electron/transfer-user`) and `bearer({requireSignature:true})` work? Use the current desktop flow in `apps/kaipu-record/src/main/services/browser-sign-in.ts:86-140`. If not, document exactly what fails.
2. **Password hash compatibility:** port `packages/infra-auth/src/config/password.ts` to `@noble/hashes/scrypt.js` (N=16384, r=8, p=1, dkLen 64, no NFKC). Prove a hash made by the current Node code verifies with the port, and time one verify inside a Convex action/httpAction.
3. **User id preservation:** confirm the component's `user.userId` field (`~/Documents/Workspace/Personal/rumik-workspace/packages/convex-api/node_modules/@convex-dev/better-auth/src/component/schema.ts:29`) can hold the legacy Postgres id and be set on import.
4. **Convex file storage at 1 GB:** does `generateUploadUrl()` accept a 1 GB POST? Time and limit. (Informs the deferred Convex storage adapter only.)
5. **R2 credentials by API:** can an R2 S3 access key be minted with an API token / `wrangler` login without the dashboard? Cite Cloudflare docs.
6. **Legacy data volume:** read-only row counts per table in Neon (`kaipu_record_*`), especially `recording`. Use `bun run db:studio` or a read-only SQL query with `packages/infra-db/.env`. Never write.

## Files

- New: `apps/documentation/src/content/docs/specs/2026-12-30-convex-migration-spikes.md` (Starlight frontmatter title + description) with one section per question: answer, evidence, impact on steps.
- Spike code lives outside the repo or in a scratch branch; do not merge it.

## Exemplars

- `~/Documents/Workspace/Personal/rumik-workspace/packages/convex-api/convex/auth.ts:87-176` (createAuth), `~/Documents/Workspace/Personal/rumik-workspace/scripts/spike-convex-byoc.ts` (spike style).

## Boundaries

No changes to apps/ or packages/. No writes to Neon or R2 production.

## Verification / evidence

Report the spike doc path and paste the key outputs (hash verify true/false + timing, counts per table). If the Convex dev deployment is missing, stop and ask the commander (owner follow-up).
