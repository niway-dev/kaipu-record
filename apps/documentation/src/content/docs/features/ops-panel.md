---
title: Ops panel
description: How ops.kaipu.app signs the operator in through Cloudflare Access and stores niway-admin-kit feature flags in its own D1 database.
lastVerified: 2026-12-29
paths:
  - apps/ops
  - apps/server-hono/src/modules/flags
  - apps/server-hono/src/user-directory.ts
  - packages/domain/src/schemas/ops-flags.ts
  - scripts/migrate-ops-d1.sh
  - scripts/wrangler-pinned.sh
  - scripts/deploy-worker.sh
  - .github/workflows/release-ops.yml
---

## What it does

`https://ops.kaipu.app` is Kaipu's operator panel: `kaipu-ops` signs the owner in through Cloudflare
Access alone and mounts `niway-admin-kit` 1.1.1's `features` add-on as an `AdminPanel`, listing
`synced-workspaces` and `workspace-directory` (both off by default). The API publishes the switches
at `GET /api/v1/flags`; the desktop app reads them at launch, before PostHog
([analytics and flags](/desktop/analytics-and-flags/)).

## How it works

1. `apps/ops` is a Hono Worker on `ops.kaipu.app` (`workers_dev` and `preview_urls` off) with static
   assets `dist/client` and its own D1 `kaipu-ops` (`DB`). It asks the API only to look people up.
2. Every non-public request — static assets and `/api/auth/*` included — passes the Worker guard's
   `verifyAccessJwt`: RS256 signature, `ACCESS_TEAM_DOMAIN` issuer, `ACCESS_AUD` audience, expiry and
   a non-blank `email`. Only `GET /healthz` is public; guarding static assets means a request that
   skips Access at the edge still gets nothing. Answers carry the security headers and `/api/*`
   `Cache-Control: no-store`.
3. The page signs in by itself: `main.tsx` posts to `/api/auth/cf-access/session`, the only session
   source. It needs a valid Access JWT whose email is in `OPERATOR_EMAILS`, reuses a valid session
   cookie for the same email, else creates the user once (a failed concurrent create re-reads it)
   and sets an 8-hour cookie. Better Auth has no password, social or sign-up. Refused/unconfigured
   states are plain messages; 503s branch on code so `auth_unavailable` is not called unconfigured;
   StrictMode is off because its double effect would open two sessions on load.
4. The `features` add-on uses `mode: "all"`: the session user's email is an operator, and the request
   carries a valid Access JWT for that same email. It finds people through the `KAIPU_USERS` binding to
   the API's `UserDirectory` entrypoint (no `fetch`), never among ops' own users (`kaipu-people.ts`).
5. Migrations `0001` and `0002` create the Better Auth and add-on tables; `0003` drops the foreign key
   from `featureGrant` to `user`, because a grant holds the id of a Kaipu account.
6. `release-ops.yml` guards config/secrets, writes the Worker secrets file, applies pinned-wrangler
   migrations and deploys; `migrate-ops-d1.sh` is CI-only and both share `scripts/wrangler-pinned.sh`.
7. The API reads the switches over its `OPS_FLAGS` service binding: the named entrypoint
   `FlagDecisions` has one read-only method, `read(userId?)`, and no `fetch`, so it adds no HTTP route.

## Modes & flags

- **`synced-workspaces`** and **`workspace-directory`**: the only entries, both `default: false`. Labs is
  [designed](/specs/2026-11-05-console-on-admin-kit-and-labs-design/), not built.
- **Modes:** On and Off apply to everyone. Under Targeted, or never saved, the feature is on for the
  Kaipu accounts added by email in "Manage people"; for anyone else ops does not decide.

## Contracts

- **`GET /api/v1/flags` works signed out; a session adds that person's grants:** `{ available, flags }`,
  where `flags` maps a registry key to `on` or `off` and leaves undecided keys out. `available: false`
  means ops or the session could not be read, so a client keeps its last answer, never `on`.
- **Only `GET /healthz` skips the Access JWT check.** Every other request, including the panel's
  static files, must carry a valid `Cf-Access-Jwt-Assertion` header.
- **`POST /api/auth/cf-access/session` is the only session creator.** No password, social, anonymous
  or sign-up route creates one. Sign-out ends it, then goes to `/cdn-cgi/access/logout`.
- **Admin routes of the `features` add-on require both proofs:** an operator session and a valid
  Access JWT for that same email. `Cf-Access-Authenticated-User-Email` is never read.
- **`OPERATOR_EMAILS` is a comma list; empty means nobody.** Missing `ACCESS_TEAM_DOMAIN`/`ACCESS_AUD`
  or short `BETTER_AUTH_SECRET` return 503 (`access_not_configured`/`not_configured`); never logged.
- **`database_id` points at the `kaipu-ops` D1.** `release-ops.yml` refuses an all-zero
  placeholder, `REPLACE_ME`, `ACCESS_JWKS_JSON`, a missing route/`database_id`, empty secret,
  `workers_dev`/`preview_urls` not false, or `BETTER_AUTH_URL` not `https://ops.kaipu.app`.

## Decisions

- **Ops owns its auth and flags in its own D1 (`kaipu-ops`), like Rumik:** the only session source is
  Cloudflare Access checked against its own small database. _Why:_ owner decision on 2026-12-28
  reversed the API-hosted version and removed its second proof and user-id allowlist. _Rejected:_
  feature state and two proofs in the API. _Reopen when:_ a second operator surface or the API needs
  them again.
- **Access-only sign-in with no password, social or sign-up:** the Worker guard verifies the JWT and
  the session endpoint requires its email in `OPERATOR_EMAILS`; kit `access` is `mode: "all"`. _Why:_
  Access is the outer door and the kit policy the inner door, so a stolen cookie or misrouted request
  grants nothing. _Rejected:_ Access alone, trusting `Cf-Access-Authenticated-User-Email`, or
  repeating the policy object (the kit defaults to `any`). _Reopen when:_ Access is not the only
  route and the kit gains one server-side identity check.
- **Only the `features` add-on, with registry `synced-workspaces` and `workspace-directory` (both
  `default: false`):** no waitlist, early access, users section or Labs. _Rejected:_ other add-ons or
  defaulting either flag on. _Reopen when:_ another add-on is planned, or either flag ships on.
- **The API reads ops over a service binding, for the signed-in person:** ops keeps its state and no
  public route opens on `ops.kaipu.app`. _Rejected:_ a public ops route, which needs an Access bypass;
  copying the state to Neon. _Reopen when:_ a signed-out install must be targeted.
- **Ops asks the API who a person is and keeps only the account id:** _Rejected:_ copying Kaipu users
  into ops or giving it Neon credentials, which spread personal data to a second database. _Reopen
  when:_ the kit's features plugin accepts an identity port (it replaces the `host` in `auth.ts`).
- **Ops has its own secret (`OPS_BETTER_AUTH_SECRET` in GitHub, `BETTER_AUTH_SECRET` on the Worker),
  never the API's:** a leak on one must not forge sessions on the other. _Reopen when:_ they share auth.
- **Local sign-in uses a dev Access token and an injected JWKS only on loopback `BETTER_AUTH_URL`.**
  _Rejected:_ a bypass flag or weak check. _Reopen when:_ Cloudflare ships a local Access emulator.
- **Ops keeps the `ops` component and `ops-v*` tag:** its release workflow is independent of the API
  and ships its own D1 migrations before the Worker. _Rejected:_ deploying ops with the API. _Reopen
  when:_ ops stops being a separate Worker.

## Gotchas

- **Ops and the API bind to each other, so a new entrypoint ships before its caller:** the switches went
  ops, API, desktop; "Manage people" goes API (`UserDirectory`), ops, desktop.
- **Never set `ACCESS_JWKS_JSON` in production.** It replaces Access's real keys; the Worker ignores
  it (with one warning) unless `BETTER_AUTH_URL` is a loopback http origin. It belongs only in `.env`.
- **`BETTER_AUTH_SECRET` must be 32+ characters or every auth request returns 503.** Better Auth
  falls back to a public default secret when the value is empty and `NODE_ENV` is not production
  (Workers do not set it), so `makeAuth` refuses; the release guard checks the same minimum.
- **Rate limits and session metadata read only `cf-connecting-ip`:** Better Auth trusts
  `x-forwarded-for` by default, and Cloudflare overwrites only `cf-connecting-ip`.
- **`gen:auth-sql` prints the full schema, not a diff.** After a model change, diff its output by hand
  into a new numbered migration; never rewrite an applied migration.
- **The feature tables live only in ops D1.** If Neon still has `feature_state` or `feature_grant`,
  the next `db:push` may drop them. Do not add a Neon migration.

The owner's setup and release steps are in the
[ops README](https://github.com/niway-dev/kaipu-record/blob/main/apps/ops/README.md#owner-runbook-agents-do-not-run-these).
