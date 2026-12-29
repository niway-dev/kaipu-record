---
title: "Step 10: `bun run server:init`"
description: "Convex backend plan (draft, ephemeral): step-10-cli-server-init."
---

Repo: ~/Documents/Workspace/Personal/kaipu-record-monorepo. Reference: ~/Documents/Workspace/Personal/rumik-workspace. Depends on 08 and 09.

## Goal

Someone who cloned the repo creates their own Kaipu deployment with one command and gets a URL to paste into the desktop app.

## Files

- `packages/cli/` (`@kaipu/cli`, bin `kaipu`) with `server init`, `server status`, `server env set`; root script `server:init`.
- Flow of `server init`: check `bunx convex` login (runs `convex login` if needed) → `convex deploy` of `packages/convex-api` → generate `BETTER_AUTH_SECRET` → choose storage: `r2` (`wrangler login`, create bucket, set CORS for direct PUT/GET; S3 key via API if the step-01 spike says it works, else print the exact dashboard link and prompt for the keys) or `s3` (endpoint, region, bucket, keys) → optional Resend / Google → `convex env set` everything via stdin → probe `/.well-known/kaipu.json` → print the server URL. Non-interactive flags for every prompt.
- `scripts/env-check.ts`: validates a deployment's env (fail closed), reused by `server status`.
- `docker-compose.minio.yml` + doc section for local MinIO.
- Docs: `features/self-hosting.md` (the fork-and-own guide, like `~/Documents/Workspace/Personal/rumik-workspace/docs/fork-and-self-host.md`).

## Exemplars

`~/Documents/Workspace/Personal/rumik-workspace/packages/application/src/byoc/envVars.ts:59`, `~/Documents/Workspace/Personal/rumik-workspace/packages/application/src/byoc/secret.ts`, `~/Documents/Workspace/Personal/rumik-workspace/scripts/env-sync-convex.ts:85,138-143` (env via stdin), `~/Documents/Workspace/Personal/rumik-workspace/packages/cli/src/config.ts:81-125`.

## Boundaries

No managed provisioning (Convex OAuth / Management API) yet. Never print secrets.

## Verification

Unit tests for env building and validation. End-to-end once against a fresh Convex dev project + MinIO: init succeeds, desktop (step 09) adds the server, signs up, uploads, downloads. Evidence: CLI transcript with secrets redacted + UI capture.
