---
title: "Secrets layout — folders and tags"
description: "How secrets are organised in Infisical: folders by blast radius, tags by consumer, and the complete variable-to-location map."
---

# Secrets layout — folders and tags

**Status: 🟢 Applied for `dev`.** The six folders exist, tags are assigned, and
`bun env:pull` filters by tag. Verified end to end: `server-hono` resolves its
values and `GET /api/auth/get-session` returns 200. `kaipu-record` receives zero
credentials. `web-hono` currently receives `DATABASE_URL`; see
[Open items](#open-items).

**Last reconciled: 2026-10-20**, against the key names in the files `bun env:pull`
generated (one file per tag) and the Zod schemas in `@kaipu/infra-env`. The folder
column was not re-read from Infisical in that pass; see
[How to reconcile](#how-to-reconcile).

`prod` is untouched — the release workflows still read GitHub Secrets.

Infisical organises secrets along two independent axes. They answer different
questions, and using only one forces a compromise that neither needs to make.

| Axis              | Question it answers              | Shape               |
| ----------------- | -------------------------------- | ------------------- |
| **Folder** (path) | What does it cost if this leaks? | One home per secret |
| **Tag**           | Who uses this?                   | Many-to-many        |

A secret in `/database` tagged `server-hono` + `web-hono` + `db-scripts` tells you
both: how much damage a leak does, and who breaks if you rotate it.

Both are enforceable. Infisical permission conditions accept `environment`,
`secretPath`, `secretName` **and** `secretTags`, so either axis can back a real
access boundary rather than a client-side convention.

## Folders: one per distinct consequence

Name folders by blast radius, because that is the only question tags cannot
answer. The test for a new folder is whether a leak there has a _different_
consequence from every existing one — not whether it belongs to a different app.

These strings are the folder descriptions set in Infisical, so the consequence
is visible at the moment someone is about to touch one. Each names what an
attacker gains and where the value is rotated.

| Folder        | Description (as set in Infisical)                                                                                                        |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `/public`     | Not a credential. Reading these grants nothing — most already ship to users or are committed in the repo.                                |
| `/database`   | Full read and write access to every user's data. Rotate in Neon.                                                                         |
| `/cloudflare` | Read and write every stored recording, and deploy or destroy Workers. Rotate in the Cloudflare dashboard.                                |
| `/auth`       | Forge session tokens and impersonate any user. Rotating it signs everyone out.                                                           |
| `/email`      | Send mail as Kaipu and spend against the account. Rotate in the Resend dashboard.                                                        |
| `/signing`    | Sign and notarize software as the registered Apple developer. A leak means malware signed with your identity. Rotate in Apple Developer. |

## Tags: one per consumer

| Tag            | Consumer                                     |
| -------------- | -------------------------------------------- |
| `server-hono`  | The API Worker                               |
| `web-hono`     | The web Worker                               |
| `kaipu-record` | The Electron desktop app                     |
| `db-scripts`   | Repo-root `db:*`, `plan`, `test:integration` |
| `ci-deploy`    | Release workflows                            |

Consumers are apps and script groups — not packages. `@kaipu/infra-env` declares
variables and `@kaipu/infra-db` reads one, but neither is a consumer: they are
libraries used _by_ the apps that are.

## Complete map — `dev`

| Secret                     | Folder        | Tags                                  |
| -------------------------- | ------------- | ------------------------------------- |
| `CORS_ORIGIN`              | `/public`     | `server-hono`                         |
| `PUBLIC_WEB_URL`           | `/public`     | `server-hono`                         |
| `BETTER_AUTH_URL`          | `/public`     | `server-hono`                         |
| `GOOGLE_CLIENT_ID`         | `/public`     | `server-hono`                         |
| `R2_BUCKET`                | `/public`     | `server-hono`                         |
| `R2_ACCOUNT_ID`            | `/public`     | `server-hono`                         |
| `VITE_SERVER_URL`          | `/public`     | `web-hono`                            |
| `VITE_PUBLIC_DOWNLOAD_URL` | `/public`     | `web-hono`                            |
| `MAIN_VITE_SERVER_URL`     | `/public`     | `kaipu-record`                        |
| `MAIN_VITE_WEB_URL`        | `/public`     | `kaipu-record`                        |
| `MAIN_VITE_POSTHOG_HOST`   | `/public`     | `kaipu-record`                        |
| `MAIN_VITE_POSTHOG_KEY`    | `/public`     | `kaipu-record`                        |
| `VITE_POSTHOG_HOST`        | `/public`     | `kaipu-record`                        |
| `VITE_POSTHOG_KEY`         | `/public`     | `kaipu-record`                        |
| `VITE_POSTHOG_PRODUCT`     | `/public`     | `kaipu-record`                        |
| `VITE_POSTHOG_SURFACE`     | `/public`     | `kaipu-record`                        |
| `VITE_VERSION_GATE_URL`    | `/public`     | `kaipu-record`                        |
| `ADMIN_USER_IDS`           | `/public`     | `server-hono`                         |
| `DATABASE_URL`             | `/database`   | `server-hono` `db-scripts` `web-hono` |
| `R2_ACCESS_KEY_ID`         | `/cloudflare` | `server-hono`                         |
| `R2_SECRET_ACCESS_KEY`     | `/cloudflare` | `server-hono`                         |
| `BETTER_AUTH_SECRET`       | `/auth`       | `server-hono`                         |
| `GOOGLE_CLIENT_SECRET`     | `/auth`       | `server-hono`                         |
| `RESEND_API_KEY`           | `/email`      | `server-hono`                         |

`MAIN_VITE_WEB_URL` is listed under `/public` because it is an origin, not a
credential; its folder has not been confirmed in Infisical.

### Read by code, deliberately not in Infisical

| Variable                       | Read by                       | Why it stays out                                                |
| ------------------------------ | ----------------------------- | --------------------------------------------------------------- |
| `AUTH_EMAIL_FROM`              | `server-hono` (`email.ts`)    | Optional; defaults to the Niway sender                          |
| `KAIPU_DISABLE_SCREEN_CAPTURE` | `kaipu-record` (main process) | Test-only switch, set by the E2E launcher                       |
| `VITE_PUBLIC_WEB_URL`          | `kaipu-record` (`auth-page`)  | Optional; defaults to `https://kaipu.app`. Undecided, see below |

## Complete map — `prod`

Everything above, plus:

| Secret                 | Folder        | Tags           |
| ---------------------- | ------------- | -------------- |
| `CSC_LINK`             | `/signing`    | `kaipu-record` |
| `CSC_KEY_PASSWORD`     | `/signing`    | `kaipu-record` |
| `APPLE_API_KEY`        | `/signing`    | `kaipu-record` |
| `APPLE_API_KEY_ID`     | `/signing`    | `kaipu-record` |
| `APPLE_API_ISSUER`     | `/signing`    | `kaipu-record` |
| `CLOUDFLARE_API_TOKEN` | `/cloudflare` | `ci-deploy`    |

### Ops secrets (GitHub `production` environment only)

`apps/ops` has its own Better Auth secret and its own Access settings, held as GitHub `production`
secrets and written to the `kaipu-ops` Worker by `release-ops.yml`; none is shared with the API:

| Name                     | Written as on the Worker | Why                                               |
| ------------------------ | ------------------------ | ------------------------------------------------- |
| `OPS_BETTER_AUTH_SECRET` | `BETTER_AUTH_SECRET`     | Signs operator sessions; never the API's secret   |
| `ACCESS_TEAM_DOMAIN`     | `ACCESS_TEAM_DOMAIN`     | Cloudflare Access issuer                          |
| `ACCESS_AUD`             | `ACCESS_AUD`             | Cloudflare Access application AUD tag             |
| `OPERATOR_EMAILS`        | `OPERATOR_EMAILS`        | Comma list of operator emails; empty means nobody |

Locally, `apps/ops` does not read Infisical: its `.env` is copied from `apps/ops/.env.example` with
placeholder Access values and a dev key from `cd apps/ops && bun scripts/dev-access-token.ts owner@example.com`
(see the [ops panel](/features/ops-panel/) doc). `bun env:pull` writes no `apps/ops/.env`.

`/signing` also carries a `dev` copy of the five signing secrets, so
`bun run build:mac` works on a laptop without granting it `prod` access.

`RELEASE_PLEASE_TOKEN` stays in GitHub Secrets deliberately: it authenticates to
GitHub, from GitHub, so routing it through an external service adds a bootstrap
dependency and no protection.

## Decisions worth knowing

**Google OAuth values (NIW2-215).** `GOOGLE_CLIENT_ID` is public by design (it appears
in every authorize URL), so it sits in `/public`; `GOOGLE_CLIENT_SECRET` can act as the
OAuth client and lives in `/auth`. `BETTER_AUTH_URL` is the web origin, not a secret.
In `prod` they are still GitHub `production` Environment values (`GOOGLE_CLIENT_SECRET`
as a secret, the other two as variables). Setup steps:
[Google OAuth runbook](/deployment/google-oauth/).

**`R2_BUCKET` and `R2_ACCOUNT_ID` live in `/public`.** Neither is a credential —
a bucket name and an account identifier, both already committed in plaintext in
release workflows. They were previously kept beside the R2 keys to avoid
splitting a credential set across two homes; tags remove that reason, because
the tag keeps the group legible even when folders separate it. What remains in
`/cloudflare` is only what actually opens something.

**`ADMIN_USER_IDS` sits in `/public`, not `/auth`.** It is the API's authorisation allow-list for
the desktop's Admin mode ([Admin mode](/features/admin-mode/)), which makes `/auth` tempting — but
that folder means "forge sessions and impersonate any user", and a list of user ids does none of
that. Reading it reveals which accounts are admins; it grants nothing, because you would still
have to authenticate as one of them. Infisical holds it for local development; the production
Worker gets it from the GitHub `production` secret `ADMIN_USER_IDS`, which `release-api.yml`
writes into `worker-secrets.json`, so a change goes to both. That workflow drops empty values and
the Worker keeps a secret it is not sent, so emptying the GitHub secret revokes nothing. Deleting
the Worker secret alone does not last either: the next release sends the GitHub secret again. To
remove every admin, set the GitHub secret to a placeholder id that matches no user, then either
release the API or put the same placeholder on the Worker with `wrangler secret put ADMIN_USER_IDS`
for an immediate effect.

The old `CONSOLE_ADMIN_USER_IDS`, `OPERATOR_ACCESS_EMAIL` and API-side Access values were removed
on 2026-12-28: ops owns its Access-only sign-in and feature flags in its own D1 (see the
[ops panel](/features/ops-panel/) doc). Note the asymmetry the blast-radius test does not capture:
_writing_ `ADMIN_USER_IDS` would grant admin to anyone you add. Write access is governed by the
identity's permissions, not by the folder, so the folder still answers the question it is meant to.

**`/auth` and `/email` hold one secret each.** That looks over-filed, but they
are different systems with different rotation procedures: `BETTER_AUTH_SECRET`
you generate yourself, the Resend key you rotate in their dashboard. Same
argument as `/database` holding one.

**Root is left empty.** `infisical export` defaults to `/`, so a fetch that
forgets `--path` now returns nothing instead of silently handing over config.
The default becomes safe rather than convenient.

## How scripts consume it

Filter by **tag**, not by path — an app's secrets deliberately span folders.
Locally, `bun env:pull` (`scripts/env-pull.sh`) writes one `.env` per tag, and
`dev` and the database scripts read those files without contacting Infisical.
There is no "fetch everything" mode, because a desktop build has no business
holding a database credential.

**One asymmetry to remember:** `infisical run` supports `--recursive`, so a tag
filter reaches every folder. **`infisical export` does not** — it reads one
`--path` at a time, so `env-pull.sh` lists the folders explicitly and
concatenates. `scripts/with-env.sh` (live `infisical run --recursive`) remains
only for the signed production desktop build. `apps/ops` is the one app with a
committed `.env.example` but no `env:pull` target: its local values are
placeholders and a locally generated dev Access key, not Infisical secrets.

## Open items

Found in the 2026-10-20 reconciliation; none blocks `bun run dev`.

1. **`web-hono` holds a database credential it does not read.** `webServerEnvSchema`
   still requires `DATABASE_URL`, and the schema's own comment says no server function
   reads it any more. Removing the `web-hono` tag alone would make the schema reject
   start-up, so the fix is to drop the key from the schema and from the web Worker's
   declared vars, then remove the tag.
2. **`VITE_PUBLIC_WEB_URL` has no home.** The desktop sign-in page reads it for its
   legal links, so in `dev` those links point to production. Either add it to
   `/public` tagged `kaipu-record`, or drop it and keep the default.
3. **Root may not be empty.** One listing of `/` returned the nine `kaipu-record`
   key names during a run with intermittent Infisical errors, so it is not
   conclusive. `env-pull.sh` never reads root, so copies there are dead; check in
   the Infisical UI and delete any.
4. **`kaipu-record` is unchecked.** It has no Zod schema, so the inventory test
   planned in the [environment schema design](/specs/2026-10-19-env-schema-without-varlock-design/)
   cannot catch a desktop variable missing from this page, which is how
   `MAIN_VITE_WEB_URL` went undocumented.

## How to reconcile

Never print values: an agent transcript or CI log is a leak. Key names are enough.

1. `bun env:pull`, then list the names per consumer:
   `cut -d= -f1 apps/server-hono/.env` (and the other three files). Each file is
   exactly one tag's view, so this verifies the **Tags** column.
2. Compare against the Zod schemas in `packages/infra-env/src/` and against
   `import.meta.env` / `process.env` reads in apps without a schema.
3. Verify the **Folder** column in the Infisical UI. `infisical secrets` prints
   values and the repository's secret guard blocks it.

## Operational notes

- **Move secrets before tagging.** Moving between folders can reset tags.
- **Mirror the structure across environments.** The script names a folder or tag
  once and lets `--env` choose; that only works if `dev` and `prod` agree.
- **An untagged secret is invisible.** It silently drops out of every filtered
  fetch — the same mute-failure class as a mistyped Vite prefix. A path at least
  has a default; a missing tag has nothing. Worth a guard that lists untagged
  secrets and fails.
