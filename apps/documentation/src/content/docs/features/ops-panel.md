---
title: Ops panel
description: How ops.kaipu.app checks the operator through Cloudflare Access, proxies Admin Kit to Convex and manages people, invitations and plans.
lastVerified: 2027-01-02
paths:
  - apps/ops
  - apps/cloud/convex/lib/opsRoutes.ts
  - apps/cloud/convex/subscriptions.ts
  - apps/cloud/convex/accessRules.ts
  - apps/cloud/convex/lib/people.ts
  - apps/cloud/convex/lib/peopleDirectory.ts
  - apps/cloud/convex/lib/personFacts.ts
  - apps/cloud/convex/lib/opsFlags.ts
  - apps/cloud/convex/http.ts
  - apps/cloud/convex/identity.ts
  - apps/cloud/convex/lib/featureRegistry.ts
  - apps/server-hono/src/modules/flags
  - apps/server-hono/src/user-directory.ts
  - packages/domain/src/schemas/ops-flags.ts
  - scripts/wrangler-pinned.sh
  - scripts/deploy-worker.sh
  - .github/workflows/release-ops.yml
---

## What it does

`https://ops.kaipu.app` is Kaipu's operator panel: the owner signs in through Cloudflare Access alone and gets `niway-admin-kit` 1.5.0 with two add-ons: People, and Features for `synced-workspaces`, `workspace-directory`, `cloud-uploads` and `library-sweep` (all off by default). Flag state, per-person grants and invitations live in Kaipu Cloud's Convex component `components.adminKit`. People invites addresses, copies the sign-up link, lists and searches accounts, blocks or unblocks them with a reason, shows and ends their sessions, and adds Kaipu's own data: plan, storage, and giving, extending or removing Pro with a history. The API publishes switches at `GET /api/v1/flags`, which the desktop app reads at launch, before PostHog ([flags](/desktop/analytics-and-flags/)).

## How it works

1. `apps/ops` is a stateless Hono Worker on `ops.kaipu.app` (`workers_dev`, `preview_urls` off) serving assets from `dist/client`. It has no D1 database, no Better Auth session and no migrations.
2. Every request except `GET /healthz` passes `verifyAccessJwt` (RS256, issuer, audience, expiry, a non-blank `email`), including static assets, so skipping Access at the edge still gets nothing. Answers carry the security headers and `/api/*` `no-store`.
3. `/api/*` additionally requires the JWT email in `OPERATOR_EMAILS`; a signed-in non-operator gets 403 `{ error: "forbidden", email }`, while static assets still load so the SPA can render the styled refusal page with a sign-out link.
4. `main.tsx` boots directly from `GET /api/ops/session`, which returns `{ email }` after the operator check. Sign-out goes straight to `/cdn-cgi/access/logout`. StrictMode is off; obsolete Better Auth 503 branches are gone.
5. `<AdminPanel />` uses `createAdminKitClient({ basePath: "/api/admin-kit" })` and shows the kit's own People section, at `/people` through `section`/`onSectionChange` (the Worker serves the page for any path). `web/person-plan.tsx` fills the slots the kit leaves for a host (`people={...}`): plan and storage in each row and in the person's drawer, and a **Plan** button. They read the `meta` that Cloud's `enrich` adds to each person; a missing or malformed `meta` shows no plan rather than `Free`.
6. `/api/admin-kit/*` is a strict same-origin proxy to `${KAIPU_API_URL}/api/admin-kit/*` for the exact `features` and `people` admin routes the panel calls (listed under Contracts). Other paths answer 404 (so probes for absent add-ons hide them), wrong methods 405. Verified Access JWT and operator email are required, writes need a same-origin `Origin`, `KAIPU_API_URL` must be a bare https origin and `OPS_API_SECRET` 32+ characters (else 503 `api_not_linked`). It forwards only pathname, query, body, `content-type` and `accept`; strips `Cookie`, incoming `Authorization`, `Cf-Access-*` and upstream `Set-Cookie`; injects `Authorization: Bearer ${OPS_API_SECRET}`; uses `redirect: "manual"` and a 5 s `AbortController` timeout; maps upstream 401/403, redirects and network errors to 502 `{ error: "api_failed" }`. Non-auth statuses such as 400 pass through.
7. `/api/ops/*` also needs a same-origin `Origin` on writes and calls `POST {KAIPU_API_URL}/ops/v1/*` through `kaipuPlansClient` in `src/kaipu-people.ts`, which strictly parses answers, keeps the 5 s timeout, bearer secret, no redirects and bare-https check. Only plans use it. The plan shows as `Free`, or `Pro` with its end date or no end date; lapsed, canceled and overdue ones show `Free` with the reason; a provider's name appears when it is not `manual`. Storage is decimal (`180 MB of 250 MB`, or `180 MB` with no cap). Plan dates format in UTC, the calendar the months rule counts in. **Plan** opens `web/plan-drawer.tsx`: plan and storage, the duration/reason form, **Remove Pro** behind a danger confirmation only for an in-force manual Pro row, a read-only line for provider-owned rows, and the history table. After a write or refusal it reads the history and the person again; closing it reloads the list when the plan changed, and `person: null` closes it.
8. `apps/cloud` mounts the admin routes of both add-ons under `/api/admin-kit/*` and builds token identity per request from `OPS_API_SECRET`. `lib/people.ts` defines People over Kaipu's accounts: `peopleDirectory.ts` reads the Better Auth users, their blocks (`accessRules`) and their sessions, and `personFacts.ts` the plan and storage. The Activity tab shows the plan history. `GET /api/v1/flags` reads switches directly with 3-state semantics. Deleting an account removes its `featureGrant` rows and its invitation.
9. Sign-up and sessions ask `accessRules.ruleFor`: a block comes from Kaipu's `accessRules` table, a pending invitation from the kit's `peopleInvitation`. Creating an account accepts its invitation; blocking deletes every session while keeping data.
10. `release-ops.yml` guards `wrangler.jsonc` (`OPS_ORIGIN`, `KAIPU_API_URL`, `workers_dev`, `preview_urls`, route, no `ACCESS_JWKS_JSON`) and secrets (`ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `OPERATOR_EMAILS`, `CLOUD_OPS_API_SECRET`), writes the Worker secrets file and deploys through `scripts/deploy-worker.sh` and `scripts/wrangler-pinned.sh`. It applies no migrations.

## Modes & flags

- **`synced-workspaces`**, **`workspace-directory`**, **`cloud-uploads`** and **`library-sweep`**: the only entries, all `default: false`. Labs is [designed](/specs/2026-11-05-console-on-admin-kit-and-labs-design/), not built.
- **Feature modes:** On and Off apply to everyone. Under Targeted, or never saved, the feature is on for the Kaipu accounts added by email in "Manage people"; for anyone else ops does not decide.
- **`SIGNUP_MODE`:** `allowlist` needs a pending invitation; `open` lets anyone create an account; a `blocked` address is refused in both. The panel reads the mode from `people/config`.

## Contracts

- **`GET /api/v1/flags` works signed out; a session adds that person's grants:** `{ available, flags }`, where `flags` maps a registry key to `on` or `off` and leaves undecided keys out. `available: true` when the component was read, with `{}` when no switch was saved; `available: false` only when the read or session lookup failed, so a client keeps its last answer, never `on`.
- **Only `GET /healthz` skips the Access JWT.** Every other path, static assets included, requires a valid JWT.
- **Every `/api/*` path requires the JWT email in `OPERATOR_EMAILS`** (comma list, empty means nobody; case-insensitive), else 403 `{ error: "forbidden", email }`. `GET /api/ops/session` answers `{ email }`. Missing `ACCESS_TEAM_DOMAIN`/`ACCESS_AUD` returns 503 `access_not_configured`; writes without a served `Origin` return 403 `bad_origin`. `Cf-Access-Authenticated-User-Email` is never read.
- **`/api/admin-kit/*` allowlist:** `GET features/{config,list,stats,grants,people}`, `POST features/{set-state,grant,revoke}`, `GET people/{config,list,profile,invitations,sessions}` and `POST people/{set-status,invitations/create,invitations/revoke,sessions/revoke,sessions/revoke-all}`. Anything else is 404, wrong methods 405. `OPS_API_SECRET` is 32+ characters, or the link is off (503 `api_not_linked`, no upstream call). Upstream 401/403/redirect/network/timeout errors answer 502 `{ error: "api_failed" }`.
- **`/api/ops/*` routes:** `GET /api/ops/session`, `POST /api/ops/people/plan`, `POST /api/ops/people/plan/remove`, `GET /api/ops/people/plan-history?id=`. The Worker checks and forwards only declared fields; an API failure answers 502 `api_failed` with route and status only, and an invalid request 400 `invalid_request`.
- **Plan routes on `/ops/v1/*` (all `.strict()` bodies):** `people.grantPlan` takes `{ id, months: 1..36 | null, note?: string (200, trimmed; empty omitted), expectedUpdatedAt: number | null }` and answers 200 `{ result }` with `granted | renewed | open_ended | changed | provider_owned | not_found`; `people.revokePlan` takes `{ id, expectedUpdatedAt: number }` and answers `revoked | changed | provider_owned | not_found`; `people.planHistory` takes `{ id }` and answers `{ person, events }` newest first, `person` null when absent. A row's `provider` and event's `source` are any non-empty names up to 64. A refusal is a 200 result, not an HTTP error.
- **A person's plan and storage**, in `people/list`'s `meta` and in `people.planHistory`'s `person`: `subscription: { plan, status, provider, currentPeriodEnd, inForce, updatedAt } | null` and `storage: { usedBytes, capacityBytes }` (`capacityBytes` null = no cap).
- **People list:** accounts come in email order and the cursor is the last address read. A search stops reading at 3 s, below the proxy's 5 s, and answers what it found with a cursor, so Next continues from there. Counts are left out when counting takes longer. Sessions show a device label, never the user agent, IP address or token.
- **`release-ops.yml` refuses** `REPLACE_ME`, `ACCESS_JWKS_JSON`, missing route, `workers_dev`/`preview_urls` not false, `vars.OPS_ORIGIN` not `https://ops.kaipu.app`, non-bare-https `KAIPU_API_URL`, or an empty/short `CLOUD_OPS_API_SECRET`.

## Decisions

- **Flag state and grants live in Convex `components.adminKit`, not ops D1:** one store serves the panel, `/api/v1/flags` and account-deletion cleanup, with no migrations or second copy. _Rejected:_ keeping ops D1 and `/internal/flag-decisions` with an Access Bypass and rate-limit rule. _Reopen when:_ flags must be managed without Convex or ops needs offline state.
- **Ops is a stateless Access-only Worker that proxies Admin Kit with a strict allowlist:** no local Better Auth, cookies or D1; the browser's cookie and Access headers never leave ops, and only the server holds `OPS_API_SECRET`. _Rejected:_ a local session database, an open `/api/admin-kit/*` proxy or forwarding the caller's `Authorization`/`Cookie`. _Reopen when:_ ops needs its own persistent state or a second backend surface.
- **Static assets check only the Access JWT; `/api/*` checks the operator email:** a signed-in non-operator still gets the panel HTML and its styled refusal page with a sign-out link. _Rejected:_ gating static assets on `OPERATOR_EMAILS`, which would answer raw JSON to a person. _Reopen when:_ Access renders a custom denial page for this app.
- **The shared `OPS_API_SECRET` makes Admin Kit audit entries read `token:ops`:** acceptable for one operator; an optional `ADMIN_KIT_TOKEN` can exist on Cloud for CLI use. _Rejected:_ per-operator tokens stored in ops. _Reopen when:_ multiple operators need distinct audit actors.
- **The sign-up gate reads Convex, never ops:** sign-up works while ops is down and self-hosters have no ops. _Rejected:_ ops D1; the kit's waitlist and early-access add-ons. _Reopen when:_ sign-up may depend on ops or self-hosters no longer manage access.
- **People is Admin Kit's, with Kaipu's plans in its slots:** invitations, accounts, sessions and blocking are what the kit was made for, and a hand-written screen missed each of its improvements. _Rejected:_ the earlier `PeopleSection` over `/api/ops/*`; feeding the kit's screen from Kaipu's old routes, which keeps two contracts. _Reopen when:_ Kaipu needs something on that screen the slots cannot hold.
- **Invitations live in the kit's `peopleInvitation`; `accessRules` keeps blocks, one row per normalized email:** the kit has no table for a block, and a block must outlive its account. `accessRules.moveInvitations` moves the older `invited` rows on every deploy, and `ruleFor` honors them until then. _Rejected:_ keeping both copies in step. _Reopen when:_ the kit stores blocks, or no server has `invited` rows left (then drop that kind).
- **`SIGNUP_MODE` stays: `allowlist` needs an invitation, `open` needs none, `blocked` is refused in both:** one switch per server, the list is data. _Rejected:_ per-address modes or removing the switch. _Reopen when:_ a server needs another sign-up mode.
- **An invitation is accepted when the account is created, and deleted with it:** it cannot be used twice, and a deleted account leaves no address behind. _Rejected:_ keeping it after the deletion. _Reopen when:_ deleting an account should restore its invitation.
- **Blocking refuses new sessions and deletes current ones; data stays; unblocking restores access:** reversible, without touching the account. _Rejected:_ Better Auth's admin plugin; deleting the account. _Reopen when:_ timed bans, roles or an audit trail are needed.
- **Sign-up and session gates:** sign-up refuses blocked addresses in every mode and uninvited addresses in `allowlist` with the same 422; sign-in refuses a blocked account only after credentials with `ACCOUNT_BLOCKED`, and Google maps the same. _Rejected:_ telling registered, blocked and unknown addresses apart, or checking only password sign-in. _Reopen when:_ another identity provider joins or the gate must explain refusals.
- **No invitation email: the panel shows a copyable sign-up link:** Resend is not configured. _Rejected:_ sending email through Resend. _Reopen when:_ email delivery is configured.
- **Only the `features` and `people` add-ons, every flag `default: false`:** _Rejected:_ other add-ons or a flag on by default. _Reopen when:_ another add-on is planned, or a flag ships on.
- **Ops asks the API who a person is and keeps only the account id:** _Rejected:_ copying Kaipu users into ops or giving it the database, which spreads personal data. _Reopen when:_ ops has to work while the API is down.
- **The people search reads every user and filters in code:** a Convex search index matches whole words and prefixes, not the middle. _Rejected:_ that index, or a lowercased copy of names to keep. _Reopen when:_ one search needs several Next clicks to cross all accounts (500 per read, 3 s per request).
- **Local sign-in uses a dev Access token and an injected JWKS only on a loopback `OPS_ORIGIN`:** _Rejected:_ a bypass flag or weak check. _Reopen when:_ Cloudflare ships a local Access emulator.
- **Ops keeps the `ops-v*` tag and independent release:** it ships a stateless Worker without touching Cloud's release. _Rejected:_ deploying ops with the API. _Reopen when:_ ops stops being a Worker or merges into Cloud.

## Gotchas

- **Never set `ACCESS_JWKS_JSON` in production.** It replaces Access's real keys; the Worker ignores it (with one warning) unless `OPS_ORIGIN` is a loopback http origin.
- **Release Cloud before Ops:** Cloud owns `components.adminKit`, `/api/admin-kit/*` and the matching `OPS_API_SECRET`. Releasing Ops first hits Cloud's 404 `/api/` fallback, so the panel treats the add-on as absent and hides it until Cloud is live.
- **Adding an Admin Kit feature route or add-on means editing Cloud's `http.ts` and Ops' proxy allowlist together.** The panel probes other add-ons (`waitlist`, `early-access`, `banners`, `feedback`); Ops answers 404 for them, which keeps them hidden. `features/me`, `features/labs` and `features/opt-in` are not mounted in Cloud.
- **Admin Kit audits through the shared secret as `token:ops`:** an optional `ADMIN_KIT_TOKEN` on Cloud is for CLI use only; Ops always presents `OPS_API_SECRET`.
- **`OPS_ORIGIN` controls both write-origin checks and the loopback JWKS guard;** `KAIPU_API_URL` must be a bare https origin (http only on localhost).
- **Blocking requires an existing account:** an invitation can be revoked, but a block starts from the account. Inviting a blocked address answers "already has an account", because the kit has no reason for a block.
- **A host section with the id `people` hides the kit's People.** Add Kaipu's data through the `people` slots, never through `sections`.
- **The plan drawer does not close while a change is saving:** the kit's `refresh` belongs to the search on screen when it was handed over, so calling it after the drawer is gone could bring back an older search. Closing after a write always reloads the list. The browser gives up on each `/api/ops/*` call at 10 s, longer than the 5 s Ops waits for the API so that Ops' own answer arrives first. A lost connection therefore holds the drawer for 20 s at most: the change, then the history.
- **Notes, tags and account deletion are off:** the kit's Convex component 1.5.0 publishes only `peopleInvitation` for People, so there is nowhere to store them.
- **No ops D1, Better Auth or flag tables remain:** the old Better Auth secret, `/internal/flag-decisions` and the `kaipu-ops` D1 are cleanup items for the owner.

The owner's setup and release steps are in the [ops README](https://github.com/niway-dev/kaipu-record/blob/main/apps/ops/README.md#owner-runbook-agents-do-not-run-these).
