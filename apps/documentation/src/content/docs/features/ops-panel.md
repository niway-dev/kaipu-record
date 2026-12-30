---
title: Ops panel
description: How ops.kaipu.app signs the operator in through Cloudflare Access and stores niway-admin-kit feature flags in its own D1 database.
lastVerified: 2026-12-29
paths:
  - apps/ops
  - apps/cloud/convex/lib/opsRoutes.ts
  - apps/cloud/convex/lib/opsFlags.ts
  - apps/server-hono/src/modules/flags
  - apps/server-hono/src/user-directory.ts
  - packages/domain/src/schemas/ops-flags.ts
  - scripts/migrate-ops-d1.sh
  - scripts/wrangler-pinned.sh
  - scripts/deploy-worker.sh
  - .github/workflows/release-ops.yml
---

## What it does

`https://ops.kaipu.app` is Kaipu's operator panel: the owner signs in through Cloudflare Access alone
and gets `niway-admin-kit` 1.2.0's `features` add-on, with `synced-workspaces` and
`workspace-directory` (both off by default). The API publishes the switches at `GET /api/v1/flags`,
which the desktop app reads at launch, before PostHog ([flags](/desktop/analytics-and-flags/)).

## How it works

1. `apps/ops` is a Hono Worker on `ops.kaipu.app` (`workers_dev`, `preview_urls` off), with assets in
   `dist/client` and its own D1 `kaipu-ops` (`DB`).
2. Every request, static assets included, passes the guard's `verifyAccessJwt` (RS256, issuer,
   audience, expiry, a non-blank `email`), so skipping Access at the edge still gets nothing. The two
   exceptions are under Contracts. Answers carry the security headers, `/api/*` `no-store`.
3. The page signs in by itself: `main.tsx` posts to `/api/auth/cf-access/session`, which reuses a
   valid session for the same email, else creates the user once (a failed concurrent create re-reads
   it) and sets an 8-hour cookie. 503s branch on code so `auth_unavailable` is not called
   unconfigured; StrictMode is off because its double effect would open two sessions on load.
4. The `features` add-on uses `mode: "all"`: an operator session plus an Access JWT for that email.
5. People are Kaipu accounts, never ops' own users (`kaipu-people.ts`): it asks
   `POST {KAIPU_API_URL}/ops/v1/users.findByEmail`, `.findByIds` (100 ids at a time) and `.search`,
   which fills the picker in "Manage people".
6. `apps/cloud` reads the switches with `GET {OPS_URL}/internal/flag-decisions?userId=…` and gives
   ops 1.5 seconds. Both calls send `Authorization: Bearer <OPS_API_SECRET>`, compared in constant
   time. `apps/server-hono` still asks for a service binding that ops no longer offers.
7. Migrations `0001` and `0002` create the Better Auth and add-on tables; `0003` drops the foreign key
   from `featureGrant` to `user`, because a grant holds the id of a Kaipu account.
8. `release-ops.yml` guards config/secrets, writes the Worker secrets file, applies pinned-wrangler
   migrations and deploys; `migrate-ops-d1.sh` is CI-only and both share `scripts/wrangler-pinned.sh`.

## Modes & flags

- **`synced-workspaces`** and **`workspace-directory`**: the only entries, both `default: false`. Labs is
  [designed](/specs/2026-11-05-console-on-admin-kit-and-labs-design/), not built.
- **Modes:** On and Off apply to everyone. Under Targeted, or never saved, the feature is on for the
  Kaipu accounts added by email in "Manage people"; for anyone else ops does not decide.

## Contracts

- **`GET /api/v1/flags` works signed out; a session adds that person's grants:** `{ available, flags }`,
  where `flags` maps a registry key to `on` or `off` and leaves undecided keys out. `available: false`
  means ops or the session could not be read, so a client keeps its last answer, never `on`.
- **Only `GET /healthz` and `GET /internal/flag-decisions` skip the Access JWT.** The second matches
  that method and exact path and is checked against `OPS_API_SECRET` instead (401 when wrong).
- **`OPS_API_SECRET` is 32+ characters, or the link is off:** ops names nobody and offers no picker,
  the API publishes no decisions and `/ops/v1/*` answers 404.
- **`/ops/v1/*` answers carry only `id`, `email`, `name`.** Search takes two characters or more,
  matches the middle of an email or name ignoring case, and returns ten at most, ordered by email.
- **`POST /api/auth/cf-access/session` is the only session creator.** No password, social, anonymous
  or sign-up route creates one. Sign-out ends it, then goes to `/cdn-cgi/access/logout`.
- **Admin routes require both proofs:** an operator session and a valid Access JWT for that same
  email. `Cf-Access-Authenticated-User-Email` is never read.
- **`OPERATOR_EMAILS` is a comma list; empty means nobody.** Missing `ACCESS_TEAM_DOMAIN`/`ACCESS_AUD`
  or short `BETTER_AUTH_SECRET` return 503 (`access_not_configured`/`not_configured`); never logged.
- **`release-ops.yml` refuses** an all-zero or missing `database_id`, `REPLACE_ME`,
  `ACCESS_JWKS_JSON`, a missing route, an empty or short secret, `workers_dev`/`preview_urls` not
  false, or a `BETTER_AUTH_URL`/`KAIPU_API_URL` that is not the production https one.

## Decisions

- **Ops owns its auth and flags in its own D1, like Rumik:** _Why:_ owner decision on 2026-12-28
  dropped the API-hosted version with its second proof and user-id allowlist. _Rejected:_ feature
  state in the API. _Reopen when:_ a second operator surface or the API needs those proofs again.
- **Access-only sign-in:** Access is the outer door and the kit policy (`mode: "all"`) the inner one,
  so a stolen cookie or misrouted request grants nothing. _Rejected:_ Access alone, trusting
  `Cf-Access-Authenticated-User-Email`, or repeating the policy object (the kit defaults to `any`).
  _Reopen when:_ Access is not the only route and the kit gains one server-side identity check.
- **Only the `features` add-on, both flags `default: false`:** _Rejected:_ other add-ons or a flag on
  by default. _Reopen when:_ another add-on is planned, or a flag ships on.
- **Ops and the API talk over HTTPS with one shared secret, `OPS_API_SECRET`:** ops keeps its Worker,
  D1 and Access; the one path the API calls needs an Access Bypass policy. _Why:_ Convex has no
  service bindings. _Rejected:_ an Access service token (a second credential to rotate for one call),
  or moving ops' state into Convex. _Reopen when:_ ops moves off Workers.
- **Ops asks the API who a person is and keeps only the account id,** through the kit's identity
  port. _Rejected:_ copying Kaipu users into ops or giving it the database, which spreads personal
  data. _Reopen when:_ ops has to work while the API is down.
- **The people search reads every user and filters in code:** a Convex search index matches whole
  words and prefixes, not the middle. _Rejected:_ that index, or a lowercased copy of names to keep.
  _Reopen when:_ the user count makes that read approach a Convex limit (500 per page today).
- **A wrong secret is rate-limited by address; the right one never is:** callers can share an address
  (Cloudflare Workers egress), so a stranger must not lock ops out. The secret's length, not the
  limit, stops guessing. _Reopen when:_ the secret may be short or typed by a person.
- **Ops has its own session secret (`OPS_BETTER_AUTH_SECRET` in GitHub), never the API's:** a leak on
  one must not forge sessions on the other. _Reopen when:_ they share auth.
- **Local sign-in uses a dev Access token and an injected JWKS only on loopback `BETTER_AUTH_URL`.**
  _Rejected:_ a bypass flag or weak check. _Reopen when:_ Cloudflare ships a local Access emulator.
- **Ops keeps the `ops` component and `ops-v*` tag:** it releases independently and ships its own D1
  migrations first. _Rejected:_ deploying ops with the API. _Reopen when:_ ops stops being a Worker.

## Gotchas

- **The API gets a new `/ops/v1` route, and the secret, before the ops release that uses them.**
- **Never set `ACCESS_JWKS_JSON` in production.** It replaces Access's real keys; the Worker ignores
  it (with one warning) unless `BETTER_AUTH_URL` is a loopback http origin.
- **`BETTER_AUTH_SECRET` must be 32+ characters or every auth request returns 503:** Better Auth
  falls back to a public default when it is empty outside production, so `makeAuth` refuses.
- **Rate limits and session metadata read only `cf-connecting-ip`:** Better Auth trusts
  `x-forwarded-for` by default, and Cloudflare overwrites only `cf-connecting-ip`.
- **`gen:auth-sql` prints the full schema, not a diff.** After a model change, diff its output by hand
  into a new numbered migration; never rewrite an applied migration.
- **The feature tables live only in ops D1:** a `db:push` may drop old Neon `feature_*` tables.

The owner's setup and release steps are in the [ops README](https://github.com/niway-dev/kaipu-record/blob/main/apps/ops/README.md#owner-runbook-agents-do-not-run-these).
