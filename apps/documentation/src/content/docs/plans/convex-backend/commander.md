---
title: "Commander: Kaipu Cloud on Convex, self-hostable by anyone"
description: "Convex backend plan (ephemeral): decisions, step order, evidence and definition of done."
sidebar:
  order: 0
---

- **Approval:** approved (owner, 2026-12-29). Run every step without pausing for approval; stop only for a
  no-go in step 01, a credential only the owner has, or a merge.
- **Builder:** deepseek (default)
- **Plan branch:** `docs/convex-backend-plan`. Its pull request stays a draft: it carries the plan,
  not code. Every step gets its own branch and pull request.

## In one minute

**Summary.** Replace the Hono API Worker, Neon Postgres and the account half of the web app with one
deployable, `apps/cloud`: a Convex deployment that holds the database, Better Auth, the HTTP API, the
cleanup crons and a static web app. Videos stay in Cloudflare R2 and travel directly between the app and
R2. Anyone with a Convex and a Cloudflare account runs `bun run server:init` and gets the same thing
Kaipu Cloud runs. The desktop app learns to talk to more than one server.

Kaipu Cloud's official address is `https://kaipu.app`: the website's Worker passes the account pages and the
API to the Convex deployment, which still creates and validates every session. A self-hosted server keeps its
own `*.convex.site` address and has no proxy.

Kaipu has no users today, so nothing is migrated: no data, no password hashes, no old ids, no support for
builds already shipped, no proxy at `api.kaipu.app`.

```mermaid
flowchart LR
  D[Desktop app] -- "bearer, /api/v1 and /api/auth" --> C
  B[Browser] -- "same-origin cookie" --> C
  subgraph C["One Convex deployment (Kaipu Cloud or yours)"]
    H[HTTP routes] --> A[Actions: use cases] --> M[(Convex tables)]
    W[Static web app]
    K[Crons] --> A
  end
  A -- "signs URLs, HEAD, DELETE" --> R[(Your R2 bucket)]
  D -- "PUT and GET, up to 1 GB" --> R
  B -- "GET (playback)" --> R
  O[Ops Worker: Kaipu Cloud only] <-- "HTTP + shared secret" --> C
```

### Decisions

| #   | Decision                                                                                                                                                                                                                      | Why                                                                                                                                                                                                                                                                            | Reopen when                                                                              | Lands in                               |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- | -------------------------------------- |
| 1   | Desktop and web both use **HTTP routes** (`/api/v1/*`, oRPC contracts); no Convex client in v1.                                                                                                                               | The desktop already has about 15 `fetch` clients, offline caches and retry queues written against these contracts, and nothing in the product updates live. A Convex client would add a second auth path (JWT) and pin every desktop build to the deployment's function names. | The first screen that must update live (for example, transfer progress seen on the web). | `features/convex-backend.md`           |
| 2   | One deployable, `apps/cloud`: `convex/` is the backend, `src/` the web app. Contracts move to `packages/api-contract`.                                                                                                        | One folder to deploy means one thing to self-host. The domain and application packages stay as they are; Convex becomes an adapter.                                                                                                                                            | A second consumer needs the Convex functions without the web app.                        | `features/convex-backend.md`           |
| 3   | Web hosting: **`@convex-dev/static-hosting`**, in app-owned root mode.                                                                                                                                                        | Official, Apache-2.0, and leaves `/api/auth/*` on the same origin. See [Hosting choice](#hosting-choice).                                                                                                                                                                      | The account pages need server rendering or response headers per route.                   | `features/self-hosting.md`             |
| 4   | Browser sessions are first-party `httpOnly` cookies. **No `crossDomain` plugin.**                                                                                                                                             | The web app and Better Auth share one origin. That plugin turns off the OAuth state-cookie check and adds a one-time session code to every callback URL.                                                                                                                       | The web app moves to another origin.                                                     | `features/authentication-hardening.md` |
| 5   | Google sign-in on the desktop: system browser → deployment's `https` page → `http://127.0.0.1:<port>`, carrying a one-time code. Email and password sign-in happens inside the app.                                           | [RFC 8252](https://datatracker.ietf.org/doc/html/rfc8252#section-7.3) loopback works without registering a URL scheme, and on any server. The PKCE exchange stays in the official `@better-auth/electron` plugin.                                                              | The plugin gains loopback support, or an OS blocks loopback listeners.                   | `features/desktop-browser-sign-in.md`  |
| 6   | Use cases run in Convex **actions**; each repository method that writes is **one mutation**.                                                                                                                                  | A mutation is a serialisable transaction, which gives quota reservation the atomicity it has today. Actions may call R2; mutations may not.                                                                                                                                    | A use case needs two repository writes to be atomic.                                     | `features/convex-backend.md`           |
| 7   | Limits are env flags: `PLANS_ENFORCED`, `STORAGE_QUOTA_ENFORCED`. **Unset means no caps**, and the API returns `capacityBytes: null`.                                                                                         | A self-hoster pays for their own bucket. Kaipu Cloud sets the flags.                                                                                                                                                                                                           | The new plans ship.                                                                      | `features/plans.md`                    |
| 8   | Sign-up is **allow-list by default** (`SIGNUP_MODE`, `SIGNUP_ALLOWED_EMAILS`); Kaipu Cloud sets `open`.                                                                                                                       | No caps plus open sign-up would give any stranger free storage on the operator's bill.                                                                                                                                                                                         | Invitations exist.                                                                       | `features/self-hosting.md`             |
| 9   | Email is optional: `EMAIL_PROVIDER=none` or `resend`. With `none`, uploads do not require a verified address and password reset is unavailable.                                                                               | A one-person server should not need a mail provider.                                                                                                                                                                                                                           | A second provider is requested.                                                          | `features/self-hosting.md`             |
| 10  | Storage is R2 through the existing `aws4fetch` adapter with a configurable endpoint.                                                                                                                                          | Already written and tested, and its tickets sign type, length and checksum. `@convex-dev/r2` would add the AWS SDK and lose that.                                                                                                                                              | Someone needs a non-R2 bucket.                                                           | `features/storage-adapters.md`         |
| 11  | Desktop **server profiles** keyed by origin; switching server restarts the app.                                                                                                                                               | Session, queue, caches and flags are created once at launch. A restart is the existing Admin-mode pattern and cannot mix two servers' state.                                                                                                                                   | Two servers must be open at once.                                                        | `features/server-profiles.md`          |
| 12  | Ops keeps its Worker, D1 and Access. Its two links become HTTP with `OPS_API_SECRET`.                                                                                                                                         | Convex cannot use Cloudflare service bindings.                                                                                                                                                                                                                                 | Ops moves off Workers.                                                                   | `features/ops-panel.md`                |
| 13  | The marketing site stays on its Worker at `kaipu.app`. It has no account pages of its own: it serves the ones Convex hosts, by proxying `/auth`, `/videos`, `/account`, `/api/auth`, `/api/v1` and `/.well-known/kaipu.json`. | It needs server rendering for search, and one official address gives first-party cookies without Convex Pro. Self-hosters need neither.                                                                                                                                        | Marketing leaves Cloudflare.                                                             | `features/convex-backend.md`           |

**Strongest argument against decision 1.** HTTP gives up Convex's main benefit, live queries, and each
request costs one HTTP action plus at least one query or mutation. With no live screen that benefit is
unused, and the domain and use-case layers do not change if a Convex client is added later.

### Resolved at approval

The owner approved the plan with its recommendations, so no question is open:

1. **Kaipu Cloud's official address is `https://kaipu.app`** (owner, 2026-12-30), not the raw
   `<name>.convex.site`. Everything still runs on Convex's free plan: the website's Worker is a proxy, so no
   custom domain is needed. Desktop profiles and Google's redirect URIs are tied to the address, so changing it
   later signs everyone out. This work has its own plan and commander:
   `/tmp/cs-plan/kaipu-app-official-address/commander.md` on the build machine, on branches
   `feat/cloud-web-proxy-address`, `chore/retire-api-release`, `feat/web-serves-kaipu-cloud` and
   `docs/kaipu-app-official-address`. That file is temporary; the decisions these
   steps rely on are:
   - The Worker serves the one web app that Convex hosts, instead of keeping a second copy of the account pages.
   - The Worker sends the visitor's address with a shared secret, `WEB_PROXY_SECRET`. Without it, all visitors
     would share Cloudflare's address, and one person's failed sign-ins would lock everybody out.
   - `SITE_URL` is the only trusted web origin, because Google's state cookie belongs to one host.

   The last branch records the lasting ones in `features/server-profiles.md` and `features/self-hosting.md`.

2. **Sign-up is allow-list by default** (decision 8). The cost is one more question in `server:init`.

### Missing credentials do not stop the work

Convex is already logged in on the build machine. The test R2 bucket and the Google redirect URI are not
ready. Until they are:

- Step 01 answers questions 1 to 7, 9 and 10, and opens the Better Auth pull request. Questions 8, 11 and 12
  are marked `pending credentials`, not failed.
- Steps 02 to 07, 09 and 11 may be built. Any evidence that needs R2 or Google is listed as not run, and that
  pull request is not reported as ready until it has been run.
- Step 08 waits for question 12, because a no-go there changes its design.
- The commander asks the owner for them once, at the start, through a private secret request. They never go
  in chat, a task brief, a commit or a log.

**Never use the bucket in `apps/server-hono/.env`** (`kaipu-private-bucket`) for tests: production uses the
same one, and step 03 tests a job that deletes objects it does not recognise.

### Out of scope

Data migration, shared links and teams, storage other than R2, the new plan design and billing, account
deletion's 7-day grace period (the purge queue and the user-deletion cascade are built; the UI is not),
several servers open at once, a published npm CLI, mobile.

## Correction to the request

The request says Convex limits HTTP action bodies to 20 MB. The current
[HTTP actions documentation](https://docs.convex.dev/functions/http-actions) limits only
`multipart/form-data` bodies to 20 MiB and states no other request-size limit. **The conclusion does not
change:** an HTTP action has 64 MiB of memory
([limits](https://docs.convex.dev/production/state/limits)), so a 1 GB video must still go straight to R2.

## Hosting choice

Checked on 2026-12-29 against the published packages, their repositories and Convex's documentation.

|                     | `@convex-dev/static-hosting` 0.2.2                           | `@samebase/convex-hosting` 0.15.0                                                           |
| ------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| Maintainer          | Convex team                                                  | One person                                                                                  |
| License             | Apache-2.0                                                   | Apache-2.0                                                                                  |
| First release       | 2026-02-27                                                   | 2026-10-11                                                                                  |
| Stability           | 0.x, one breaking minor with a migration guide               | "Before 1.0: a minor release can change the API"; more than ten minors in a month           |
| Use                 | About 271,000 npm downloads a month, 34 stars                | About 1,100 npm downloads a month, 3 stars                                                  |
| Serves              | Static files, SPA fallback, ETag, immutable hashed assets    | Static files and server rendering, `_headers`, `_redirects`                                 |
| Limits              | 1,800 files, 2 MiB manifest, `GET` only, sets only `nosniff` | The build output is bundled into `convex/http.ts`; a plain `convex deploy` is not supported |
| Better Auth cookies | Same origin as `/api/auth/*`, plain first-party cookies      | Same                                                                                        |

**Recommendation: static hosting.** The account pages sit behind a sign-in, so server rendering brings
no search benefit, and self-hosters should not depend on a one-person package that changes its API weekly.
What we give up: per-route security headers. The web app ships a `<meta>` content security policy, and
`SameSite=Lax` cookies are not sent inside another site's iframe.

Sources: [component page](https://www.convex.dev/components/static-hosting),
[static-hosting repository and `INTEGRATION.md`](https://github.com/convex/static-hosting),
[samebase/convex-hosting](https://github.com/samebase/convex-hosting), npm registry metadata,
[Better Auth on Convex, React guide](https://labs.convex.dev/better-auth/framework-guides/react). That guide
calls `crossDomain` required for client-side apps because it assumes they are served from another origin;
here they are not. `convex.site` is on the Public Suffix List, so one deployment cannot set cookies for
another.

## Recorded decisions this plan changes

Each is rewritten in place by the step that ships the change.

| Feature doc                   | Recorded today                                                      | Change                                                          | Was its _Reopen when_ signal met?                                                         |
| ----------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `desktop-browser-sign-in.md`  | No password field in the app                                        | Reversed: in-app email and password                             | No. Owner's decision                                                                      |
| `desktop-browser-sign-in.md`  | Loopback return rejected in favour of `kaipu://`                    | Reversed: loopback. The official plugin still does the exchange | No. Owner's decision                                                                      |
| `desktop-browser-sign-in.md`  | A new session per device, bearer in `auth.enc`, paste-code fallback | Kept, one file per server                                       | n/a                                                                                       |
| `ops-panel.md`                | Ops and API talk over service bindings                              | Replaced by HTTP and a shared secret                            | No, but the reason is gone: the API leaves Workers                                        |
| `authentication-hardening.md` | Rate-limit counters in Postgres; custom scrypt parameters           | Counters in Convex; Better Auth's default hasher                | No, but the reason is gone: there is no Postgres and there are no existing hashes to read |
| `authentication-hardening.md` | Google claim guard, CSRF check, `SameSite=Lax`, 32-character secret | Kept and ported with their tests                                | n/a                                                                                       |
| `plans.md`                    | Plan table outside Better Auth, one row per user, `manual` provider | Kept, in Convex                                                 | n/a                                                                                       |

## Facts every step relies on

- The use cases in `packages/application/src/cloud` and the ports in `packages/domain` are the
  specification. Their tests (`cloud.test.ts`, 1,399 lines) must keep passing. Only the shape of
  "capacity" changes (step 04).
- `apps/server-hono` and the account pages in `apps/web-hono` keep working until step 12. New
  code is added beside them, so the API and the website stay releasable; step 13 deletes the old API.
- Local work needs no Convex account: with nothing configured, `npx convex dev --once` provisions a
  [local deployment](https://docs.convex.dev/cli/agent-mode). Google, the public hosting and the client
  address header need a cloud deployment.
- Reference implementation of most Convex patterns:
  `~/Documents/Workspace/Personal/rumik-workspace` (called "Rumik" in the steps). Read it; do not import it.

## Steps

| Step                                                            | Delivers                                                            | Depends on                | Size   |
| --------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------- | ------ |
| [01](/plans/convex-backend/step-01-spikes/)                     | Go or no-go on the risky assumptions; Better Auth bump              | Approval                  | medium |
| [02](/plans/convex-backend/step-02-foundation-and-auth/)        | `apps/cloud`, schema, Better Auth with every guard                  | 01                        | heavy  |
| [03](/plans/convex-backend/step-03-storage-and-crons/)          | R2 adapter, Convex repositories, cleanup crons                      | 02                        | heavy  |
| [04](/plans/convex-backend/step-04-api-and-discovery/)          | `/api/v1`, discovery document, env gating, unlimited capacity       | 03                        | heavy  |
| [05](/plans/convex-backend/step-05-ops-links/)                  | Ops and Convex over HTTP                                            | 04                        | light  |
| [06](/plans/convex-backend/step-06-web-shell-and-sign-in/)      | Static web app: hosting, sign-in, desktop bridge page               | 04                        | heavy  |
| [07](/plans/convex-backend/step-07-web-account-and-videos/)     | Static web app: account, storage, your videos                       | 06                        | heavy  |
| [08](/plans/convex-backend/step-08-desktop-sign-in/)            | Loopback sign-in, email and password in the app                     | 06, 09                    | heavy  |
| [09](/plans/convex-backend/step-09-desktop-unlimited-capacity/) | Desktop understands "no cap"                                        | 04                        | light  |
| [10](/plans/convex-backend/step-10-desktop-server-profiles/)    | Add, switch and remove servers                                      | 08                        | heavy  |
| [11](/plans/convex-backend/step-11-server-cli/)                 | `server:init`, `server:status`, `server:upgrade`                    | 07                        | medium |
| [12](/plans/convex-backend/step-12-kaipu-cloud-cutover/)        | Kaipu Cloud deployed, release workflows, `kaipu.app` as its address | 05, 10, 11                | heavy  |
| [13](/plans/convex-backend/step-13-decommission/)               | Old backend removed, feature docs written, plan deleted             | 12 verified in production | medium |

### Waves

At most two heavy builders run at once.

```mermaid
flowchart LR
  s01[01 spikes] --> s02[02 auth] --> s03[03 storage] --> s04[04 API]
  s04 --> s05[05 ops]
  s04 --> s06[06 web sign-in] --> s07[07 web account] --> s11[11 CLI]
  s04 --> s09[09 no cap] --> s08[08 desktop sign-in] --> s10[10 profiles]
  s06 --> s08
  s05 --> s12[12 cutover]
  s10 --> s12
  s11 --> s12 --> s13[13 decommission]
```

1. **01** alone. A no-go stops the plan and comes back to the owner.
2. **02 → 03 → 04** in sequence: one stack.
3. **05**, **06** and **09** together (one heavy, two light).
4. **07** and **08** together.
5. **10** and **11** together.
6. **12**, then **13** once production is verified.

### Branches and stacks

`gh stack` stacks are linear, so parallel work starts from `main` after the owner merges what it needs.

| Stack   | Branches, bottom to top                                                                                             | Starts when                             |
| ------- | ------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| single  | `chore/convex-spikes` (01)                                                                                          | approval                                |
| Backend | `feat/cloud-auth` (02) → `feat/cloud-storage` (03) → `feat/cloud-api` (04)                                          | 01 merged                               |
| single  | `feat/ops-http-links` (05)                                                                                          | Backend merged                          |
| Web     | `feat/cloud-web-sign-in` (06) → `feat/cloud-web-account` (07) → `feat/server-cli` (11)                              | Backend merged                          |
| Desktop | `feat/desktop-unlimited-capacity` (09) → `feat/desktop-loopback-sign-in` (08) → `feat/desktop-server-profiles` (10) | Backend merged; 08 also needs 06 merged |
| single  | `feat/kaipu-cloud-cutover` (12)                                                                                     | all of the above merged                 |
| single  | `chore/remove-old-backend` (13)                                                                                     | 12 verified in production               |

**Two releases are on hold until step 12: ops from now (2026-12-29), and desktop after 08 merges.** `main`
expects a server that production does not run. Ops is already there: the pending
[ops 1.1.0 release](https://github.com/niway-dev/kaipu-record/pull/863) needs the API's `UserDirectory`,
which the published API (`api-v0.6.0`) does not have. Until step 12, do not release ops or the old API, and do
not run `db:push` on production.

## Evidence per step

Each pull request carries the commands it ran with their output, and what follows. Screens use the
repository's `verify` skill.

| Step | Required evidence                                                                                                           |
| ---- | --------------------------------------------------------------------------------------------------------------------------- |
| 01   | `spike-results.md` on the plan branch: every question answered with the command and its output                              |
| 02   | Test output for the account-claim guard and rate limits; `curl` transcript of sign-up, sign-in, get-session                 |
| 03   | Repository tests; one real upload, confirm and delete on a test bucket, with keys and URLs redacted                         |
| 04   | Contract tests; `curl` of `/.well-known/kaipu.json` with and without the env flags                                          |
| 05   | Tests for 401 and 404; the ops people list reachable and unreachable; the search picker                                     |
| 06   | Before and after captures of sign-in, sign-up, reset, desktop start and desktop done, at 390 px and 1280 px, light and dark |
| 07   | Captures of overview, videos (empty, list, playing), storage with a cap and without, sign-in methods                        |
| 08   | Video of Google sign-in returning to the app; captures of the email form and each error; paste fallback                     |
| 09   | Captures of the storage card and quota bar with and without a cap                                                           |
| 10   | Video of adding a server and switching; captures of every server state                                                      |
| 11   | Transcript of a full `server:init` on an empty deployment and of a second run that changes nothing, secrets redacted        |
| 12   | Production smoke table: sign-in, upload, playback, delete, ops lookup, `curl` of discovery                                  |
| 13   | `git grep` proof that no reference is left; full `bun run verify` output                                                    |

## Definition of done

**Behaviour**

1. From a clean clone, `bun run server:init` ends by printing a server URL. Adding that URL in the desktop
   app, signing in with email, uploading a video, playing it on that server's web page and deleting it
   all work, with no request to Kaipu Cloud's API.
2. The same works on Kaipu Cloud with Google sign-in, and the browser returns to the app by itself.
3. A server with no quota flags accepts uploads beyond 250 MB of total storage. Kaipu Cloud refuses them on
   the free plan with today's message.
4. Two servers in the desktop app never share a session, a queue, a cache or a flag.
5. The crons release expired reservations, retry deletes and remove orphan objects, seen in the logs.
6. `apps/server-hono`, `packages/infra-db` and `packages/infra-auth` are gone from `main`.

**Checks:** `bun run verify` green on every pull request, plus required CI.

**Review gate:** one pre-PR review per pull request (`antigravity`, `gemini-4-neon`). Steps 02, 05 and 08 are
security-sensitive: the reviewer gets the threat notes in the step file.

**Proof:** the evidence table above. Anything not run is listed as not run.

**Documentation:** step 13 creates `features/convex-backend.md`, `features/storage-adapters.md`,
`features/self-hosting.md` and `features/server-profiles.md`, and rewrites the affected `## Decisions`
(`cs-document-feature`).

## Owner follow-ups

| What                                                                                                                                     | When                        |
| ---------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| Create a test R2 bucket and an "Object Read & Write" token limited to it                                                                 | now; closes 01, holds 03    |
| Create a Google OAuth client for testing, with the redirect URI the commander gives                                                      | now; closes 01, holds 08    |
| Create the production deployment on the free plan; its `.convex.site` address is what the website's Worker proxies to                    | before 12                   |
| Create the production Convex project and its deploy key; put it in Infisical and the GitHub `production` environment                     | before 12                   |
| Create the production R2 token limited to the bucket (Wrangler cannot create one)                                                        | before 12                   |
| Add `https://kaipu.app/api/auth/callback/google` to the Google OAuth client, keeping the current URI                                     | before 12                   |
| In Infisical `prod`, create `WEB_PROXY_SECRET` and set `SITE_URL`, `MAIN_VITE_SERVER_URL` and `MAIN_VITE_WEB_URL` to `https://kaipu.app` | before the switch in 12     |
| Provide the Resend key and the verified sender address                                                                                   | before 12                   |
| Set `OPS_API_SECRET` in both Convex and the ops Worker                                                                                   | before 12                   |
| Do not merge the ops 1.1.0 release pull request (#863), release the API or run `db:push` on production                                   | from now until 12           |
| Add a Cloudflare Access _Bypass_ policy for the single path `/internal/flag-decisions` on the ops hostname                               | before the ops deploy in 12 |
| Upload a video close to 1 GB from the packaged app on macOS; it has never been run there                                                 | during 12                   |
| Turn on the `cloud-uploads` release flag for Kaipu Cloud, or decide to remove it                                                         | after 12                    |
| Retire Neon, the API Worker and the `api.kaipu.app` DNS record, then rotate the old auth, database and R2 secrets                        | after 13                    |
| Close the plan pull request, or merge it before 13 so that step deletes the folder                                                       | after 13                    |
