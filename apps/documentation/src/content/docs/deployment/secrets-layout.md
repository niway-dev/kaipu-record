---
title: "Secrets layout — folders and tags"
description: How Infisical secrets are organised, with folders by what a leak allows and tags by consumer, and how scripts and releases get them.
lastVerified: 2027-01-02
paths:
  - scripts/env-pull.sh
  - scripts/with-env.sh
  - scripts/require-env.sh
  - packages/infra-env/src
  - apps/kaipu-record/scripts/build-mac-local.sh
  - .github/workflows/release-ops.yml
  - .github/workflows/release-cloud.yml
  - scripts/server/env-push.ts
  - scripts/server/release.ts
  - scripts/server/lib/variables.ts
---

## What it does

Secrets are organised in Infisical on two axes: the **folder** says what a leak allows, the **tag**
says who uses the value. `bun env:pull` turns `dev` into one `.env` per consumer. A release never
calls Infisical: it reads GitHub `production`, which `bun env:push prod` fills from Infisical `prod`.

## How it works

The variable list is not repeated here: see `packages/infra-env/src/` and `scripts/env-pull.sh`.

| Folder     | A leak here allows                                       | Holds                                |
| ---------- | -------------------------------------------------------- | ------------------------------------ |
| `/public`  | Nothing; these values grant no access                    | Addresses, identifiers, settings     |
| `/auth`    | Acting as the running server: sessions, recordings, mail | Better Auth, Google, R2 keys, Resend |
| `/deploy`  | Replacing the server or its data with other code         | `CONVEX_DEPLOY_KEY`, `CLOUDFLARE_*`  |
| `/signing` | Shipping software signed as the Apple developer          | `APPLE_*`, `CSC_*`                   |

| Tag            | Consumer                                                                             |
| -------------- | ------------------------------------------------------------------------------------ |
| `web-hono`     | Web Worker; locally set `KAIPU_API_URL=http://127.0.0.1:3211`, or it uses production |
| `kaipu-record` | Desktop app                                                                          |
| `cloud`        | Kaipu Cloud, the Convex server (`apps/cloud`)                                        |
| `ci-deploy`    | Release credentials; `env-pull.sh` writes no file                                    |

`env-pull.sh` filters by tag and lists the four folders one by one, because `infisical export` has no
`--recursive`; a new folder must be added there and in `scripts/server/lib/infisical.ts`. A folder
that an environment lacks counts as empty; `.env` files are replaced only if every fetch succeeds.
`scripts/with-env.sh` runs live `infisical run` (`--tags` is recursive, `--path` is not), passing when `CI` is set.

### Kaipu Cloud: Infisical → GitHub → Convex

Values are changed only in Infisical. `scripts/server/lib/variables.ts` lists them.

| Environment | Command or trigger  | Path of a value                              |
| ----------- | ------------------- | -------------------------------------------- |
| `dev`       | `bun env:push dev`  | Infisical → the linked Convex dev deployment |
| `prod`      | `bun env:push prod` | Infisical → GitHub `production`              |
| `prod`      | a `cloud-v*` tag    | GitHub `production` → Convex, with the code  |

- Both read the tag `cloud`, refuse values that the server or the release would reject, print names
  only and ask before they write. In GitHub each one is `CLOUD_<name>`.
- `env:push prod` also needs `CONVEX_DEPLOY_KEY` (folder `/deploy`, tag `cloud`, `prod` only),
  and copies the two desktop addresses `MAIN_VITE_SERVER_URL` and `MAIN_VITE_WEB_URL`.
- `release-cloud.yml` runs `scripts/server/release.ts`: build, set the variables, deploy, check. A
  missing required value stops it before anything changes. `R2_ENDPOINT` comes from `R2_ACCOUNT_ID`.
- **Behind `kaipu.app`:** from the owner's switch, prod `SITE_URL`, `MAIN_VITE_SERVER_URL` and `MAIN_VITE_WEB_URL` are
  `https://kaipu.app`, plus `WEB_PROXY_SECRET`. Release cloud, web, then desktop, one right after
  the other: between cloud and web, sign-in works nowhere.

`apps/ops` has three GitHub `production` secrets of its own, shared with no API value:
`ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` and `OPERATOR_EMAILS`; its link secret `CLOUD_OPS_API_SECRET` is
written by `env:push prod` from Infisical `OPS_API_SECRET` (tag `cloud`). It has no Better Auth or D1
secret any more. Locally copy `apps/ops/.env.example` and run
`cd apps/ops && bun scripts/dev-access-token.ts owner@example.com` for a dev Access key
([ops panel](/features/ops-panel/)). Outside Infisical: `RELEASE_PLEASE_TOKEN` (GitHub only) and
optional `AUTH_EMAIL_FROM`, `VITE_PUBLIC_WEB_URL`, `KAIPU_DISABLE_SCREEN_CAPTURE`.

## Decisions

- **Folders by what a leak allows, tags by consumer:** one axis alone forces a compromise, and
  Infisical permissions can condition on either. _Rejected:_ one folder per app. _Reopen when:_ an
  access rule cannot be written with path or tag.
- **Four folders, not one per provider:** the server holds its R2, Resend and session keys together,
  so whoever takes one there takes all; separate folders protected nothing. _Rejected:_ `/database`,
  `/cloudflare` and `/email`. _Reopen when:_ a person or tool may read only some of `/auth`.
- **The old API and its database have no values in Infisical:** Kaipu Cloud replaces them, so
  `env:pull` writes no file for them. _Reopen when:_ the old API is developed again.
- **`R2_BUCKET` and `R2_ACCOUNT_ID` are in `/public`:** identifiers open nothing; only the R2 keys
  belong in `/auth`. _Rejected:_ keeping the set in one folder, since the tag already groups it.
- **`ADMIN_USER_IDS` is in `/public`:** knowing who has Admin mode grants nothing without
  authenticating as them ([Admin mode](/features/admin-mode/)). _Rejected:_ `/auth`. Write access
  still grants admin, governed by permissions rather than folders. (`CONSOLE_ADMIN_USER_IDS`,
  `OPERATOR_ACCESS_EMAIL`, API-side Access values and `OPS_URL` were removed; flags now live in
  `components.adminKit` and ops is stateless.)
- **`GOOGLE_CLIENT_ID` is public, `GOOGLE_CLIENT_SECRET` is in `/auth`:** see [Google OAuth](/deployment/google-oauth/).
- **Convex holds copies, set by each deploy:** one source to change and audit, and a new deployment
  is rebuilt from it. _Rejected:_ values set once on Convex by hand, which drift from Infisical. _Reopen when:_ Infisical syncs to Convex itself.
- **A `cloud` variable that leaves Infisical is removed everywhere:** from GitHub by `env:push prod`
  and from Convex by the next release, so deleting `ADMIN_USER_IDS` revokes it. _Rejected:_
  additive, as the Workers are. A name the server no longer reads is listed as retired: only removed, never read or set. The release empties them together before it removes them one by one,
  because the server refuses half of a pair (Google) and reads an empty value as unset. _Reopen when:_ a value has to live on Convex alone.
- **Kaipu Cloud's GitHub names start with `CLOUD_`:** the desktop release reads plain names,
  which `env:push prod` would overwrite or remove. `release-ops.yml` reads `CLOUD_OPS_API_SECRET` on
  purpose: both ends must hold one value (`env:push prod` writes it; the Worker keeps
  `OPS_API_SECRET`). `CLOUD_WEB_PROXY_SECRET`, at least 32 characters, serves the cloud and website
  releases. The latter refuses to deploy without it: Kaipu Cloud would count every visitor as the
  Worker, unnoticed. _Rejected:_ sharing the names. _Reopen when:_ no other release reads them.
- **The root folder stays empty:** a fetch without `--path` returns nothing. _Reopen when:_ a tool can only read `/`.
- **`RELEASE_PLEASE_TOKEN` stays in GitHub:** it is used there only, so a store adds no protection.

## Gotchas

- **The old API's revocation is by hand.** It is no longer released, so the Worker `kaipu-api` keeps
  the `ADMIN_USER_IDS` of its last release. To remove every Admin-mode user there, `wrangler secret put`
  a placeholder id that matches no user.
- **Changing `BETTER_AUTH_SECRET` signs everyone out.** Rotate it only on purpose.
- **An untagged secret is silently absent** from filtered fetches. `env:push` lists what it did not
  find; read it before accepting. Moving a secret can reset its tags, so move first, then tag.
- **`build-mac-local.sh` reads `--env prod --path /kaipu-record`**, which is not one of the four
  folders. Check that it supplies the signing values before relying on `bun run build:mac`; see
  [macOS build signing](/deployment/macos-build-signing/).
- **The desktop app has no env schema:** find a missing variable by its `import.meta.env` reads.
- **Never print values** when auditing. Compare key names: `cut -d= -f1 apps/web-hono/.env`.
