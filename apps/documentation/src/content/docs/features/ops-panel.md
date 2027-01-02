---
title: Ops panel
description: How ops.kaipu.app signs the operator in through Cloudflare Access, stores feature flags in its own D1 and manages invitations and accounts through Convex.
lastVerified: 2027-01-01
paths:
  - apps/ops
  - apps/cloud/convex/lib/opsRoutes.ts
  - apps/cloud/convex/subscriptions.ts
  - apps/cloud/convex/accessRules.ts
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

`https://ops.kaipu.app` is Kaipu's operator panel: the owner signs in through Cloudflare Access alone and gets `niway-admin-kit` 1.2.0's `features` add-on, with `synced-workspaces`, `workspace-directory`, `cloud-uploads` and `library-sweep` (all off by default). A People section invites addresses, copies the sign-up link, lists accounts with their plan and storage, blocks or unblocks them, and gives, extends or removes Pro with a history. Invitations, blocks, subscription rows and their history live in Convex (`accessRules`, `subscriptions`, `subscriptionEvents`), never in ops D1. The API publishes the switches at `GET /api/v1/flags`, which the desktop app reads at launch, before PostHog ([flags](/desktop/analytics-and-flags/)).

## How it works

1. `apps/ops` is a Hono Worker on `ops.kaipu.app` (`workers_dev`, `preview_urls` off), with assets in `dist/client` and its own D1 `kaipu-ops` (`DB`).
2. Every request, static assets included, passes the guard's `verifyAccessJwt` (RS256, issuer, audience, expiry, a non-blank `email`), so skipping Access at the edge still gets nothing. The two exceptions are under Contracts. Answers carry the security headers, `/api/*` `no-store`.
3. The page signs in by itself: `main.tsx` posts to `/api/auth/cf-access/session`, which reuses a valid session for the same email, else creates the user once (a failed concurrent create re-reads it) and sets an 8-hour cookie. 503s branch on code so `auth_unavailable` is not called unconfigured; StrictMode is off because its double effect would open two sessions on load.
4. The `features` add-on uses `mode: "all"`: an operator session plus an Access JWT for that email.
5. The People section lives in `<AdminPanel sections>` at `/people` (kept in the URL with `section`/`onSectionChange`; the Worker serves the page for any path) and talks only to `/api/ops/*` in `src/ops-api.ts`, which in turn calls `kaipuUsersClient` in `src/kaipu-people.ts` over `POST {KAIPU_API_URL}/ops/v1/*`. The Accounts table shows plan (`Free`, or `Pro` with its end date or no end date; lapsed, canceled and overdue rows show `Free` with the reason; a provider's name when it is not `manual`) and decimal storage (`180 MB of 250 MB`, or `180 MB` with no cap). Plan dates are formatted in UTC, the calendar the months rule counts in, so an end date never shifts a day. Row action **Plan** opens `web/plan-drawer.tsx`: plan and storage, a duration and reason form to give or extend Pro, **Remove Pro** behind a danger confirmation only for an in-force manual Pro row, a read-only line for provider-owned rows, and the history table with its summary. After a write or refusal it refreshes the history and replaces that person's row in place, leaving the search, loaded pages and cursor untouched; `person: null` closes the drawer and removes the row.
6. `/api/ops/*` guards, in order: the global Access JWT; 503 `not_configured` when `BETTER_AUTH_SECRET` is short or missing and 503 `auth_unavailable` when auth throws; a Better Auth session of an `OPERATOR_EMAILS` address equal to the JWT's email (401 `session_required`, 403 `forbidden`); on writes, an `Origin` we serve (403 `bad_origin`). No link answers 503 `api_not_linked`; an API failure answers 502 `api_failed` with route and status only.
7. People are Kaipu accounts, never ops' own users (`kaipu-people.ts`): the API client strictly parses answers, keeps the 5 s timeout, bearer secret, no redirects and bare-https address check, and asks `users.*`, `invites.*` and `people.*`. Ops stores no invitations, accounts, blocks or subscriptions in D1. Ops only checks plan request bodies (id 128, whole months 1–36 or null, note 200, `expectedUpdatedAt` number or null) and forwards declared fields; Convex owns the period rule, the refusal results and the history.
8. `apps/cloud` gates sign-up and sessions on `accessRules`: `allowlist` needs an `invited` row, `open` needs none, and `blocked` is refused in both; a created account consumes its invitation; blocking deletes every session and blocks new ones while keeping data; unblocking deletes the block row.
9. `apps/cloud` mounts Admin Kit's `features` routes under `/api/admin-kit/*` from its `components.adminKit` Convex component and reads switches directly from it; `GET /api/v1/flags` answers `available: true` (with `{}` when no switch was saved) and `available: false` only on a read or session error. `apps/server-hono` still asks for a service binding that ops no longer offers; the panel's Worker and D1 stay until the stateless proxy ships.
10. Migrations `0001` and `0002` create the Better Auth and add-on tables; `0003` drops the foreign key from `featureGrant` to `user`, because a grant holds the id of a Kaipu account.
11. `release-ops.yml` guards config/secrets, writes the Worker secrets file, applies pinned-wrangler migrations and deploys; `migrate-ops-d1.sh` is CI-only and both share `scripts/wrangler-pinned.sh`.

## Modes & flags

- **`synced-workspaces`**, **`workspace-directory`**, **`cloud-uploads`** and **`library-sweep`**: the only entries, all `default: false`. Labs is [designed](/specs/2026-11-05-console-on-admin-kit-and-labs-design/), not built.
- **Feature modes:** On and Off apply to everyone. Under Targeted, or never saved, the feature is on for the Kaipu accounts added by email in "Manage people"; for anyone else ops does not decide.
- **`SIGNUP_MODE`:** `allowlist` needs an `invited` row; `open` lets anyone create an account; a `blocked` address is refused in both.

## Contracts

- **`GET /api/v1/flags` works signed out; a session adds that person's grants:** `{ available, flags }`, where `flags` maps a registry key to `on` or `off` and leaves undecided keys out. `available: true` when the component was read, with `{}` when no switch was saved; `available: false` only when the read or session lookup failed, so a client keeps its last answer, never `on`.
- **Only `GET /healthz` and `GET /internal/flag-decisions` skip the Access JWT.** The second matches that method and exact path and is checked against `OPS_API_SECRET` instead (401 when wrong).
- **`OPS_API_SECRET` (32+ characters) gates `/ops/v1/*` and `/api/admin-kit/*` access (optional 32+ character `ADMIN_KIT_TOKEN` also grants `/api/admin-kit/*` access):** when `OPS_API_SECRET` is missing or short, `/ops/v1/*` answers 404 (ops names nobody and offers no picker); `/api/admin-kit/*` answers 401 when neither token is configured; `GET /api/v1/flags` reads `components.adminKit` directly regardless of either token.
- **`POST /ops/v1/*` carries only `id`, `email`, `name` for users; accounts also carry `createdAt`, `blocked`, `subscription: { plan, status, provider, currentPeriodEnd, inForce, updatedAt } | null` and `storage: { usedBytes, capacityBytes }` (`capacityBytes` null = no cap).** `invites.list` answers `{ mode, signUpUrl, invites: [{ email, invitedAt }] }`, `invites.add` `{ results: [{ email, result }] }`, `invites.cancel` `{ cancelled }`, `people.list` `{ people, nextCursor }` (search takes 2+ characters, matches mid-text ignoring case, returns ten at most by email and stops reading after 5 s with a 503) and `people.block`/`people.unblock` `{ found }`.
- **Plan routes on `/ops/v1/*` (all `.strict()` bodies):** `people.grantPlan` takes `{ id, months: 1..36 | null, note?: string (200, trimmed; empty omitted), expectedUpdatedAt: number | null }` and answers 200 `{ result }` with `granted | renewed | open_ended | changed | provider_owned | not_found`; `people.revokePlan` takes `{ id, expectedUpdatedAt: number }` and answers `revoked | changed | provider_owned | not_found`; `people.planHistory` takes `{ id }` and answers `{ person, events }` newest first, `person` null when the account does not exist. Each event carries `{ id, kind: granted|renewed|revoked, source, plan, months, periodStart, periodEnd, note, createdAt }` with null for absent values. A row's `provider` and an event's `source` are any non-empty names up to 64, so an unknown provider or source still parses and displays instead of breaking the table or the history of the people who pay. A refusal is a 200 result, not an HTTP error.
- **`/api/ops/*` routes:** `GET|POST /api/ops/invites`, `POST /api/ops/invites/cancel`, `GET /api/ops/people`, `POST /api/ops/people/block`, `POST /api/ops/people/unblock`, `POST /api/ops/people/plan`, `POST /api/ops/people/plan/remove` and `GET /api/ops/people/plan-history?id=`. The Worker forwards only the declared fields and checks id (128), months, note and `expectedUpdatedAt` before calling Convex.
- **`POST /api/auth/cf-access/session` is the only session creator.** No password, social, anonymous or sign-up route creates one. Sign-out ends it, then goes to `/cdn-cgi/access/logout`.
- **Admin routes require both proofs:** an operator session and a valid Access JWT for that same email. `Cf-Access-Authenticated-User-Email` is never read.
- **`OPERATOR_EMAILS` is a comma list; empty means nobody.** Missing `ACCESS_TEAM_DOMAIN`/`ACCESS_AUD` or short `BETTER_AUTH_SECRET` return 503 (`access_not_configured`/`not_configured`); never logged.
- **`release-ops.yml` refuses** an all-zero or missing `database_id`, `REPLACE_ME`, `ACCESS_JWKS_JSON`, a missing route, an empty or short secret, `workers_dev`/`preview_urls` not false, equal secrets, a wrong `BETTER_AUTH_URL`, or a `KAIPU_API_URL` not a bare https origin.

## Decisions

- **Access rules live in Convex (`accessRules`), written by ops over `/ops/v1`:** sign-up works while ops is down and self-hosters have no ops; same shape as Rumik. _Rejected:_ ops D1; the kit's waitlist and early-access add-ons. _Reopen when:_ sign-up may depend on ops or self-hosters no longer need to manage access.
- **One row per normalized email, `kind: "invited" | "blocked"`, no row means no opinion:** existing accounts need no migration. _Rejected:_ separate tables per state or per-account rows. _Reopen when:_ rules need history or per-invitation metadata.
- **`SIGNUP_MODE` stays: `allowlist` needs an `invited` row, `open` needs none, `blocked` is refused in both:** one switch per server, the list is data. _Rejected:_ per-address modes or removing the switch. _Reopen when:_ a server needs another sign-up mode.
- **An invitation is consumed when the account is created:** `invited` rows are exactly the pending invitations. _Rejected:_ keeping accepted rows until manual cleanup. _Reopen when:_ deleting an account should restore its invitation or one invitation may be reused.
- **Blocking refuses new sessions and deletes current ones; data stays; unblocking restores access:** reversible, without touching the account. _Rejected:_ Better Auth's admin plugin (role and ban columns plus endpoints for one flag); deleting the account. _Reopen when:_ timed bans, roles or an audit trail are needed.
- **Sign-up and session gates:** sign-up refuses blocked addresses in every mode and uninvited addresses in `allowlist` with the same 422; sign-in refuses a blocked account only after credentials with `ACCOUNT_BLOCKED`, and Google maps the same. _Rejected:_ telling registered, blocked and unknown addresses apart, or checking only password sign-in. _Reopen when:_ another identity provider joins or the gate must explain refusals.
- **No invitation email: the panel shows a copyable sign-up link:** Resend is not configured. _Rejected:_ sending email through Resend. _Reopen when:_ email delivery is configured.
- **The People section goes through `<AdminPanel sections>` and `/api/ops/*`:** reuses the kit's sidebar, CSS and toasts and the Worker's existing `no-store` and JSON 404. _Rejected:_ a separate page with its own router. _Reopen when:_ the panel needs routes outside `AdminPanel`.
- **Ops owns its auth and flags in its own D1, like Rumik:** owner decision on 2026-12-28 dropped the API-hosted version with its second proof and user-id allowlist. _Rejected:_ feature state in the API. _Reopen when:_ a second operator surface or the API needs those proofs again.
- **Access-only sign-in:** Access is the outer door and the kit policy (`mode: "all"`) the inner one, so a stolen cookie or misrouted request grants nothing. _Rejected:_ Access alone, trusting `Cf-Access-Authenticated-User-Email`, or repeating the policy object. _Reopen when:_ Access is not the only route and the kit gains one server-side identity check.
- **Only the `features` add-on, every flag `default: false`:** _Rejected:_ other add-ons or a flag on by default. _Reopen when:_ another add-on is planned, or a flag ships on.
- **Ops and the API talk over HTTPS with one shared secret, `OPS_API_SECRET`:** ops keeps its Worker, D1 and Access; the one path the API calls needs an Access Bypass policy. _Rejected:_ an Access service token (a second credential to rotate for one call), or moving ops' state into Convex. _Reopen when:_ ops moves off Workers.
- **Ops asks the API who a person is and keeps only the account id:** _Rejected:_ copying Kaipu users into ops or giving it the database, which spreads personal data. _Reopen when:_ ops has to work while the API is down.
- **The people search reads every user and filters in code:** a Convex search index matches whole words and prefixes, not the middle. _Rejected:_ that index, or a lowercased copy of names to keep. _Reopen when:_ a search logs that it gave up at 5 s (500 users per page today).
- **A wrong secret is rate-limited by address; the right one never is:** callers can share an address (Cloudflare Workers egress), so a stranger must not lock ops out. The secret's length, not the limit, stops guessing. _Reopen when:_ the secret may be short or typed by a person.
- **Ops has its own session secret (`OPS_BETTER_AUTH_SECRET` in GitHub), never the API's:** a leak on one must not forge sessions on the other. _Reopen when:_ they share auth.
- **Local sign-in uses a dev Access token and an injected JWKS only on loopback `BETTER_AUTH_URL`.** _Rejected:_ a bypass flag or weak check. _Reopen when:_ Cloudflare ships a local Access emulator.
- **Ops keeps the `ops` component and `ops-v*` tag:** it releases independently and ships its own D1 migrations first. _Rejected:_ deploying ops with the API. _Reopen when:_ ops stops being a Worker.

## Gotchas

- **The panel lists only the flags in `apps/ops/src/feature-registry.ts`.** A flag added to the desktop's `FLAG_NAMES` does not appear here until it is added there and ops is released.
- **Release order: Kaipu Cloud before ops.** The API gets every new `/ops/v1` route, and the secret, before the ops release that uses them; People fails without the plan routes.
- **Never set `ACCESS_JWKS_JSON` in production.** It replaces Access's real keys; the Worker ignores it (with one warning) unless `BETTER_AUTH_URL` is a loopback http origin.
- **`BETTER_AUTH_SECRET` must be 32+ characters or every auth request returns 503:** Better Auth falls back to a public default when it is empty outside production, so `makeAuth` refuses.
- **Rate limits and session metadata read only `cf-connecting-ip`:** Better Auth trusts `x-forwarded-for` by default, and Cloudflare overwrites only `cf-connecting-ip`.
- **`gen:auth-sql` prints the full schema, not a diff.** After a model change, diff its output by hand into a new numbered migration; never rewrite an applied migration.
- **The feature tables live only in ops D1:** a `db:push` may drop old Neon `feature_*` tables.
- **Blocking requires an existing account:** an invitation can be cancelled, but a block row is created only through `people.block`, which finds the account first.

The owner's setup and release steps are in the [ops README](https://github.com/niway-dev/kaipu-record/blob/main/apps/ops/README.md#owner-runbook-agents-do-not-run-these).
