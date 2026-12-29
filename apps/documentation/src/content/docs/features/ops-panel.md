---
title: Ops panel
description: How ops.kaipu.app signs the operator in through Cloudflare Access and stores niway-admin-kit feature flags in its own D1 database.
lastVerified: 2026-12-28
paths:
  - apps/ops
  - apps/ops/migrations
  - scripts/migrate-ops-d1.sh
  - scripts/deploy-worker.sh
  - .github/workflows/release-ops.yml
  - release-please-config.json
---

## What it does

`https://ops.kaipu.app` is Kaipu's operator panel. The `kaipu-ops` Worker signs the owner in
through Cloudflare Access alone and mounts the `features` add-on of `niway-admin-kit` 1.1.1 as an
`AdminPanel`, listing `synced-workspaces` and `workspace-directory`, both off by default. **No
client reads these flags yet:** the desktop still resolves flags through PostHog with per-OS
defaults and a kill switch, so changing a switch affects nothing until a follow-up wires the
desktop. Because the flags now live in the ops D1, that future reader also needs a way to read them
from ops; that reader and endpoint are not built.

## How it works

1. `apps/ops` is a Hono Worker on `ops.kaipu.app` (`workers_dev` and `preview_urls` off) with static
   assets `dist/client` and its own D1 database `kaipu-ops` (binding `DB`). It has no proxy to the
   API and no `API_SERVICE` binding.
2. Every non-public request — including static assets and `/api/auth/*` — is checked by the Worker
   guard with `verifyAccessJwt`: RS256 signature, issuer from `ACCESS_TEAM_DOMAIN`, audience
   `ACCESS_AUD`, expiry and a string `email` claim. Only `GET /healthz` is public. Answers carry the
   security headers and `/api/*` answers carry `Cache-Control: no-store`.
3. The page signs in by itself: `main.tsx` posts to `/api/auth/cf-access/session`. That endpoint is
   the only way to get a Better Auth session: it requires a valid Access JWT whose email is in
   `OPERATOR_EMAILS`, creates the user once, and sets an 8-hour session cookie. Better Auth has no
   password, social provider or sign-up enabled. A refused or unconfigured state renders a plain
   message instead of a login form.
4. `features({ registry, access })` uses `mode: "all"` with two custom policies: the session user's
   email is an operator, and the request carries a valid Access JWT for that same email.
5. `migrations/0001_better_auth.sql` and `0002_features.sql` create the Better Auth tables
   (`user`, `session`, `account`, `verification`, `rateLimit`) and the add-on tables (`featureState`,
   `featureGrant`) in the ops D1; `scripts/gen-auth-sql.ts` regenerates them from `makeAuth`.
6. `release-ops.yml` guards `wrangler.jsonc` and the four secrets, writes the Worker secrets file
   (`OPS_BETTER_AUTH_SECRET` becomes `BETTER_AUTH_SECRET`), applies the D1 migrations with the pinned
   wrangler and deploys; `pr-checks.yml` dry-runs the same Worker bundle.

## Modes & flags

- **`synced-workspaces`** and **`workspace-directory`**: the registry's only entries, both
  `default: false` on every OS. The desktop flag reader, release-flag migration and Labs are not
  built; pending parts are in the
  [Console on admin-kit and Labs design](/specs/2026-11-05-console-on-admin-kit-and-labs-design/).

## Contracts

- **Only `GET /healthz` skips the Access JWT check.** Every other request, including the panel's
  static files, must carry a valid `Cf-Access-Jwt-Assertion` header.
- **`POST /api/auth/cf-access/session` is the only session creator.** No password, social, anonymous
  or sign-up route creates a session or user.
- **Admin routes of the `features` add-on require both proofs:** an operator session and a valid
  Access JWT for that same email. `Cf-Access-Authenticated-User-Email` is never read.
- **`OPERATOR_EMAILS` is a comma list; missing or empty means nobody.** Missing `ACCESS_TEAM_DOMAIN`
  or `ACCESS_AUD` returns `503 access_not_configured`; a missing or short `BETTER_AUTH_SECRET`
  returns `503 not_configured`. Values are never logged.
- **`database_id` is a placeholder until the owner creates the D1.** `release-ops.yml` refuses to
  deploy while `wrangler.jsonc` contains the placeholder, `REPLACE_ME`, `ACCESS_JWKS_JSON`, a
  missing route, or an empty required secret.

## Decisions

- **Ops owns its auth and flags in its own D1 (`kaipu-ops`), like Rumik:** the only way to get a
  session is Cloudflare Access checked against its own small database. _Why:_ owner decision on
  2026-12-28 after the API-hosted version shipped; it removes the second proof and user-id allowlist
  from the API. _Rejected:_ feature state and two proofs in the API (reversed). _Reopen when:_ a
  second operator surface needs shared identity, or flags must be served by the API again.
- **Access-only sign-in with no password, social or sign-up:** the Worker guard verifies the JWT on
  every request and the session endpoint requires its email in `OPERATOR_EMAILS`; the kit's `access`
  is `mode: "all"` (session user is an operator and the JWT belongs to that user). _Why:_ Access is
  the outer door and the kit policy stays the inner door, so a stolen session cookie or a misrouted
  request grants nothing. _Rejected:_ Access in front of the host alone, trusting the
  `Cf-Access-Authenticated-User-Email` header, or repeating the policy object at call sites (the kit
  defaults to `any`). _Reopen when:_ Access is no longer the only route to the Worker and the kit
  gains a single server-side identity check.
- **Only the `features` add-on, with registry `synced-workspaces` and `workspace-directory`, both
  `default: false`:** the two release flags that are off on every OS; no waitlist, early access,
  users section or Labs. _Rejected:_ installing other add-ons or defaulting either flag on. _Reopen
  when:_ another add-on is planned, or either flag ships on by default.
- **The desktop does not read these flags in this plan:** PostHog has per-OS defaults and a kill
  switch that plain booleans would break. _Rejected:_ switching the desktop in this step. _Reopen
  when:_ the desktop follow-up replaces PostHog resolution with these flags.
- **Ops has its own Better Auth secret (`OPS_BETTER_AUTH_SECRET` in GitHub, `BETTER_AUTH_SECRET` on
  the Worker), never the API's:** a leak or rotation on one surface must not forge sessions on the
  other. _Rejected:_ reusing the API's `BETTER_AUTH_SECRET`. _Reopen when:_ the Workers share auth.
- **Local sign-in uses a dev Access token and an injected JWKS only on a loopback `BETTER_AUTH_URL`:**
  Access cannot be passed locally, and the guard stays unchanged. _Rejected:_ a bypass flag or weak
  local check. _Reopen when:_ Cloudflare ships a local Access emulator.
- **Ops keeps the `ops` component and `ops-v*` tag:** its release workflow is independent of the API
  and ships its own D1 migrations before the Worker. _Rejected:_ deploying ops with the API.
  _Reopen when:_ ops stops being a separate Worker.

## Gotchas

- **Never set `ACCESS_JWKS_JSON` in production.** It replaces Access's real keys; the Worker ignores
  it (with one warning) unless `BETTER_AUTH_URL` is a loopback http origin. It belongs only in `.env`.
- **`OPS_BETTER_AUTH_SECRET` must be 32+ characters or every auth request returns 503.** The release
  guard checks it; a local secret shorter than 32 characters reproduces the refusal.
- **The API no longer has `/api/auth/features/*`, the four old env vars or the `feature_state` /
  `feature_grant` Drizzle tables.** Do not add a Neon migration for them; they live only in ops D1.

**Owner runbook (agents do not run these):**

1. Cloudflare Access: create a self-hosted app for host `ops.kaipu.app` only (never `*.kaipu.app`),
   policy allowing only the owner's email. Copy its AUD tag.
2. D1: `wrangler d1 create kaipu-ops`, then put its `database_id` in `apps/ops/wrangler.jsonc`.
3. GitHub `production` environment: allow tag `ops-v*` in the deployment policy; add the four secrets
   `OPS_BETTER_AUTH_SECRET` (random 32+ characters, never the API's), `ACCESS_TEAM_DOMAIN`,
   `ACCESS_AUD` and `OPERATOR_EMAILS`.
4. Release ops: merge the ops release pull request or push an `ops-v*` tag; the workflow applies the
   migrations to `kaipu-ops` and deploys. Verify: the panel opens with both flags, a private window is
   stopped by Access, and a request without the Access JWT header is refused by the Worker.
