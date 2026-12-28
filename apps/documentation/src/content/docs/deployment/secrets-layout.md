---
title: "Secrets layout — folders and tags"
description: How Infisical secrets are organised, with folders by blast radius and tags by consumer, and how scripts and releases get them.
lastVerified: 2026-12-29
paths:
  - scripts/env-pull.sh
  - scripts/with-env.sh
  - scripts/require-env.sh
  - packages/infra-env/src
  - apps/kaipu-record/scripts/build-mac-local.sh
  - .github/workflows/release-api.yml
  - .github/workflows/release-ops.yml
---

## What it does

Secrets are organised in Infisical on two axes: the **folder** says what a leak costs, the **tag**
says who uses the value. `bun env:pull` turns the `dev` environment into one `.env` per consumer.
Releases do not use Infisical: the workflows read GitHub Secrets and Variables.

## How it works

The variable list is not repeated here: `packages/infra-env/src/` declares what the API and web
need, and `scripts/env-pull.sh` what each file is built from.

| Folder        | A leak here means                       |
| ------------- | --------------------------------------- |
| `/public`     | Nothing; these values grant no access   |
| `/database`   | Read and write of all user data         |
| `/cloudflare` | Stored recordings and Workers           |
| `/auth`       | Forged sessions, impersonating any user |
| `/email`      | Mail sent as Kaipu                      |
| `/signing`    | Software signed as the Apple developer  |

| Tag            | Consumer                                               |
| -------------- | ------------------------------------------------------ |
| `server-hono`  | API Worker                                             |
| `web-hono`     | Web Worker                                             |
| `kaipu-record` | Desktop app                                            |
| `db-scripts`   | `packages/infra-db/.env` (`db:*`, `plan`, integration) |
| `ci-deploy`    | Release credentials; `env-pull.sh` writes no file      |

`env-pull.sh` filters by tag and lists the six folders one by one, because `infisical export` has no
`--recursive`. It replaces the `.env` files only if every fetch succeeds. `scripts/with-env.sh` wraps
a live `infisical run` (`--tags` is recursive, `--path` is not) and passes through when `CI` is set.

`apps/ops` is outside Infisical by design: production uses four GitHub `production` secrets
(`OPS_BETTER_AUTH_SECRET` written as `BETTER_AUTH_SECRET`, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`,
`OPERATOR_EMAILS`) with none shared with the API; locally copy `apps/ops/.env.example` and generate
a dev Access key with `cd apps/ops && bun scripts/dev-access-token.ts owner@example.com`
([ops panel](/features/ops-panel/)). Also outside Infisical: `RELEASE_PLEASE_TOKEN` (GitHub only)
and optional `AUTH_EMAIL_FROM`, `VITE_PUBLIC_WEB_URL`, `KAIPU_DISABLE_SCREEN_CAPTURE`.

## Decisions

- **Folders by blast radius, tags by consumer:** one axis alone forces a compromise, and Infisical
  permissions can condition on either. _Rejected:_ one folder per app. _Reopen when:_ an access rule
  cannot be written with path or tag.
- **`R2_BUCKET` and `R2_ACCOUNT_ID` are in `/public`:** identifiers open nothing; only the R2 keys
  belong in `/cloudflare`. _Rejected:_ keeping the set in one folder, since the tag already groups it.
- **`ADMIN_USER_IDS` is in `/public`:** knowing who has Admin mode grants nothing without
  authenticating as them ([Admin mode](/features/admin-mode/)). _Rejected:_ `/auth`. Write access
  still grants admin, governed by permissions rather than folders. (`CONSOLE_ADMIN_USER_IDS`,
  `OPERATOR_ACCESS_EMAIL` and API-side Access values were removed when ops moved to its own D1.)
- **`GOOGLE_CLIENT_ID` is public, `GOOGLE_CLIENT_SECRET` is in `/auth`:** setup in
  [Google OAuth](/deployment/google-oauth/).
- **The root folder stays empty:** a fetch without `--path` then returns nothing.
  _Reopen when:_ a tool can only read `/`.
- **`RELEASE_PLEASE_TOKEN` stays in GitHub:** it authenticates to GitHub from GitHub; an external
  store would add a dependency and no protection.

## Gotchas

- **Production revocation is not in Infisical.** `release-api.yml` sends `ADMIN_USER_IDS` from
  GitHub Secrets and drops empty values, so emptying it revokes nothing. Deleting the Worker secret
  alone does not last either: the next release sends it again. To remove every Admin-mode user, set
  the GitHub secret to a placeholder id and release, or also `wrangler secret put` it immediately.
- **An untagged secret is silently absent** from filtered fetches. Moving a secret between folders
  can reset its tags, so move first, then tag.
- **A new folder must be added to `env-pull.sh`**, or its values go missing without an error.
- **`build-mac-local.sh` reads `--env prod --path /kaipu-record`**, which is not one of the six
  folders. Check that it supplies the signing values before relying on `bun run build:mac`; see
  [macOS build signing](/deployment/macos-build-signing/).
- **`web-hono` receives a `DATABASE_URL` it never uses:** `webServerEnvSchema` still requires it, so
  removing the tag alone stops start-up. Change the schema and the Worker vars first.
- **The desktop app has no env schema**, so nothing catches a missing desktop variable; compare
  against its `import.meta.env` reads and `.env.example`.
- **Never print values** when auditing. Compare key names: `cut -d= -f1 apps/server-hono/.env`.
  Check folders in the Infisical UI.
