---
title: "Commander: Kaipu cloud on Convex + bring-your-own server"
description: "Convex backend plan (draft, ephemeral): commander."
---

Approval: pending
Builder: deepseek (default)
Repo: ~/Documents/Workspace/Personal/kaipu-record-monorepo (own account, `github-csdev`, gh `csdev19`; PRs land on `niway-dev/kaipu-record`).
Reference repo (read-only, patterns to port): ~/Documents/Workspace/Personal/rumik-workspace

## Goal

1. Kaipu Cloud's backend moves from `apps/server-hono` (Hono on Workers + Neon/Drizzle + Better Auth) to Convex. One backend: Kaipu Cloud runs the same Convex code anyone can deploy.
2. Object storage is chosen per deployment. v1: any S3-compatible bucket (R2 default, MinIO, AWS S3, B2). Convex file storage is deferred (see Decisions).
3. The desktop app can point at any Kaipu deployment (server profile + `/.well-known/kaipu.json`) instead of the build-time `MAIN_VITE_SERVER_URL`.
4. Someone without a web app can sign in: in-app email/password, Google via an https bridge on the deployment, and verify/reset pages served by Convex.
5. A CLI (`bun run server:init`) provisions a deployment.
6. `apps/ops` keeps its own Worker, D1 and Access; only its two links to the API change from service bindings to HTTP.

## Decisions (approved in chat unless marked)

- **REST compatibility layer:** Convex `httpAction`s serve the current `/api/v1` paths and `{data,error}` envelope. Desktop and web keep their HTTP clients; old desktop builds keep working through `api.kaipu.app`, which becomes a proxy Worker to `<prod>.convex.site`. Not a public versioned spec yet. _Rejected:_ desktop on `ConvexHttpClient` (rewrites ~15 call sites, breaks shipped builds).
- **Stable user id:** every Kaipu table, storage key, ops grant and `ADMIN_USER_IDS` uses `kaipuUserId` (the Better Auth component's `user.userId` field), never the Convex `_id`. Migrated users keep their Postgres id; new users get a generated one. Reason: storage keys `videos/<userId>/…`, ops `featureGrant.userId`, desktop `publishedBy` and trash `cloud.userId` already hold the old ids.
- **Passwords:** custom `emailAndPassword.password` hooks reproduce Kaipu's scrypt exactly (N=16384, r=8, p=1, 64-byte key, `hexSalt:hexKey`, no NFKC) with `@noble/hashes` (no `node:crypto` in Convex V8). `BETTER_AUTH_SECRET` is carried over unchanged so encrypted OAuth tokens still decrypt.
- **Desktop auth:** keep `@better-auth/electron` + `bearer({requireSignature:true})` + `liveSession` on Convex so shipped builds still sign in; add in-app email/password and Rumik's one-time-token https bridge for deployments without a web app.
- **Storage v1 = S3-compatible only:** one `S3FileStorage` adapter (R2 is an endpoint), presigned with `AwsV4Signer` so mutations can sign without `fetch`. Each revision row stores its `store`. Convex `_storage` is deferred: its upload is a POST returning `{storageId}`, no `If-None-Match`/size/sha256 on write, and downloads >20 MB need chunked `206` handling the desktop does not do. Reopen with a ticket v2 (`method`, confirm body, ranged download) after the spike measures 1 GB POST uploads.
- **Self-hosted vs cloud:** env flags on the deployment like Rumik (`KAIPU_INSTANCE_MODE`, `STORAGE_QUOTA_ENFORCED`, `PLANS_ENFORCED`, `EMAIL_PROVIDER`). Unset = self-hosted: no plan caps, and with `EMAIL_PROVIDER=none` the verified-email upload gate is skipped and the first account is the owner.
- **Cleanup jobs run as Convex crons** (sweep reservations, retry deletes, purge, orphan sweep) — today nothing schedules them.
- **Sessions are dropped at cutover:** everyone signs in again (approved).
- **Rate limits:** Convex has no `cf-connecting-ip`. The proxy Workers (`api.kaipu.app`, `web-hono`) forward the client IP in a header authenticated by a shared secret; direct `.convex.site` traffic uses the last `x-forwarded-for` hop.
- **CLI in-repo first:** `bun run server:init` (approved); npm publish later.
- **Cutover order:** Kaipu Cloud moves to Convex (steps 02–07) before desktop server profiles (08–09), so the risky migration is not tied to a desktop release.
- 🔴 **Unresolved — legacy `recording` table:** step 01 counts its rows. Owner decides: migrate (default proposal) or drop it with the old dashboard list (`apps/web-hono/src/hooks/use-recordings.ts`).

## Steps

| Step | File                                   | Depends on                 | Heavy |
| ---- | -------------------------------------- | -------------------------- | ----- |
| 01   | step-01-spikes.md                      | —                          | light |
| 02   | step-02-convex-foundation.md           | 01                         | heavy |
| 03   | step-03-storage-and-cloud-assets.md    | 02                         | heavy |
| 04   | step-04-account-directory-discovery.md | 02                         | heavy |
| 05   | step-05-ops-http-links.md              | 02                         | light |
| 06   | step-06-rest-compat-layer.md           | 03, 04, 05                 | heavy |
| 07   | step-07-migration-and-cutover.md       | 06                         | heavy |
| 08   | step-08-webless-sign-in.md             | 07                         | heavy |
| 09   | step-09-desktop-server-profiles.md     | 07                         | heavy |
| 10   | step-10-cli-server-init.md             | 08, 09                     | heavy |
| 11   | step-11-decommission.md                | 10 + owner prod validation | light |

## Waves (max 2 heavy builders at once)

1. 01 (report only, no PR or a docs PR).
2. 2.
3. 03 ∥ 04, plus 05 (light) alongside.
4. 6.
5. 07 → **owner runs the cutover** with the runbook; commander waits for the owner's "cutover done".
6. 08 ∥ 09.
7. 10.
8. 11 only after the owner confirms production has been validated.

Branches: dependent PRs are a `gh stack` (never `gh pr create --base <branch>`); see the stacked-prs hub page. 03/04/05 are siblings on 02. Every step updates or creates its owning living doc under `apps/documentation/src/content/docs/features/` (`cs-document-feature`). New docs: `features/convex-backend.md`, `features/storage-adapters.md`, `features/self-hosting.md`, `features/server-profiles.md`.

## Evidence per step

Command output for tests and checks in every PR. UI captures (verify skill) for 08 and 09: the desktop sign-in screen, the server picker, and a cloud upload against a non-default server. Step 07: dry-run migration report (row counts per table, before/after) and the runbook.

## Definition of Done

- Kaipu Cloud runs on Convex in production; existing users sign in with their old passwords; their cloud assets list and download; uploads respect plans; crons run.
- A shipped (pre-migration) desktop build still signs in and uploads through `api.kaipu.app`.
- A fresh deployment made with `bun run server:init` (Convex + MinIO or R2) accepts sign-up, upload and download from the new desktop build pointed at it, with no web app.
- ops panel still reads users and serves flags.
- `bun run verify` green; `cs-review` gate passed on every PR; living docs updated; `server-hono`, `infra-db`, `infra-auth` (Drizzle) and Neon removed in step 11.

## Owner follow-ups

- Before step 02: create the Convex team and the `kaipu-dev` and `kaipu-prod` deployments; put `CONVEX_DEPLOY_KEY` (prod) in GitHub Environment `production` and the dev deployment name in Infisical. Decide the Convex plan (cost).
- After step 01: decide the legacy `recording` table (migrate or drop).
- Step 05 merge: create `OPS_API_SECRET` and set it in ops (`wrangler secret put`) and the Convex prod deployment.
- Before cutover: add `https://<prod>.convex.site/api/auth/callback/google` and the desktop bridge callback to the Google OAuth client.
- Cutover (step 07): run the runbook during a quiet window; announce that everyone signs in again.
- After step 09: release a desktop build with server profiles.
- Before step 11: validate production for at least a week; keep the Neon project (paused) 30 days after step 11, then delete it.
- PR #864 (`fix/ops-dev-startup`) is independent; merge it whenever.
