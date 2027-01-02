---
title: "Self-hosting a Kaipu server"
description: "Create, check and upgrade your own Kaipu server on Convex and Cloudflare R2 with three commands."
lastVerified: 2026-12-30
paths:
  - scripts/server
  - apps/cloud/convex/lib/env.ts
  - apps/cloud/.env.example
  - packages/infra-storage/src/r2-storage.ts
---

# Self-hosting a Kaipu server

## What it does

A Kaipu server is one [Convex](https://www.convex.dev) deployment (database, sign-in, API and web
app) and one [Cloudflare R2](https://developers.cloudflare.com/r2/) bucket (the videos). People use
it at the deployment's own address. Kaipu Cloud alone sits behind a website, at `kaipu.app`; your
server needs no proxy, no `WEB_PROXY_SECRET` and no domain. From a clean clone:

```bash
bun install
bun run server:init     # creates the server and prints its address
bun run server:status   # checks it
bun run server:upgrade  # deploys this checkout after a git pull
```

You need [Bun](https://bun.sh), [Node](https://nodejs.org) 20 or newer, a Convex account and a
Cloudflare account with R2 enabled, which [asks for a payment method](https://developers.cloudflare.com/r2/api/tokens/).
The commands check the local tools and tell you what to install; they install nothing.

## How it works

`server:init` runs these steps, and can be stopped and run again at any of them:

1. Signs in to Convex and links a project, unless one is linked (`apps/cloud/.env.local`).
2. Asks for the server name; Google sign-in and Resend email are optional. Sets
   `SIGNUP_MODE=allowlist`.
3. Generates `BETTER_AUTH_SECRET`, unless the server has one.
4. Signs in to Cloudflare with `wrangler`, creates the bucket and allows the web app's address in
   its CORS rules (`GET`, `HEAD`, `PUT`).
5. Opens the page where **you** create the S3 keys, with the permission _Object Read & Write_,
   limited to that bucket. Paste both; they stay hidden.
6. Uploads, reads and deletes a small object to prove the keys.
7. Sets the variables, builds the web app, then deploys the backend and the web app.
8. Reads `/.well-known/kaipu.json` and `/api/v1/health`, then asks for the email addresses to
   invite. A server that already has an account or a pending invitation takes an empty answer; a
   first run without a terminal fails after the deploy and prints the invite command.

Create your account right away at `<address>/auth/signup`. With no ops panel, invite more people
from `apps/cloud` with `npx convex run --prod accessRules:invite '{"emails":["a@b.com"]}'`
(drop `--prod` on a development deployment). With Resend each one is emailed the sign-up link. In a
desktop build with server profiles, add the address under Settings → Server. For Google, register
`<address>/api/auth/callback/google` as a redirect URI.

`server:status` checks that the deployment answers, that the required variables are there (by name),
that the R2 keys work, that discovery, health and the web app are served, and that the server runs
this checkout's commit. It exits 0 only when all of them pass. It and `server:init` ask the
deployment's own address; a different `SITE_URL` is reported by `server:status` and never fails it.

`server:upgrade` shows the target, the commit the server runs and this checkout's. It builds the web
app, so that a failed build changes nothing, deploys the backend and then the web app, and runs the
status checks. Without `--force` it refuses a checkout with local changes, a folder that is not a git
checkout, and a checkout that does not contain the server's commit.

## Modes & flags

| Flag                    | Commands | Effect                                                                      |
| ----------------------- | -------- | --------------------------------------------------------------------------- |
| `--dev`                 | all      | Uses the linked development deployment instead of production                |
| `--yes`                 | all      | Keeps current and default answers; first invitations and new keys are asked |
| `--dry-run`             | all      | Prints what would happen and changes nothing                                |
| `--force`               | upgrade  | Deploys what it would otherwise refuse                                      |
| `--jurisdiction <name>` | init     | A bucket restricted to a region, such as `eu` or `fedramp`                  |

Without a terminal, a question with no answer is an error, never a wait.

## Decisions

- **The server is its own state.** A run continues from what Convex and R2 report. Rejected: a local
  state file, which goes stale and ties the server to one machine. Reopen when a step leaves nothing
  that either service can report.
- **A person creates the S3 keys.** Wrangler cannot, and asking for a Cloudflare API token would
  hand over more than one bucket. Reopen when wrangler can create R2 S3 keys.
- **Secrets travel on standard input and are never printed or written to a file**, so other programs
  and the shell history cannot read them. The R2 variables are saved only after the keys work.
- **The deployed commit is a deployment variable** (`KAIPU_DEPLOYED_COMMIT`), written after each
  deploy. Rejected: a version route in the server, which nothing else needs. Reopen when a client
  needs the server's version.
- **The printed target is the real one.** The three commands refuse `CONVEX_DEPLOY_KEY`, the
  self-hosted Convex variables, a `CONVEX_DEPLOYMENT` that is not the linked one, and `--dev` on a
  production link. Rejected: ignoring them, which would act on a server the person did not ask for.
  Kaipu Cloud's own release is a separate command that takes only the key
  ([secrets layout](/deployment/secrets-layout/)). Reopen if self-hosters want unattended upgrades.
- **No limits are turned on.** `PLANS_ENFORCED` and `STORAGE_QUOTA_ENFORCED` stay unset, and in the
  default `allowlist` mode only invited addresses can sign up: `server:init` invites the first
  ones after the deploy, because `accessRules:invite` exists only then, and that command invites more.

## Gotchas

- Give the bucket to one server only: a daily job deletes objects it has no record of under this
  server's account prefixes.
- `BETTER_AUTH_SECRET` is never replaced. Changing it signs everyone out.
- Without an email provider nobody can reset a password and addresses are not verified, so invite
  your own address and register it first: anyone who knows it could otherwise claim it.
- `server:init` does not look at CORS again while the saved keys work. After changing `SITE_URL`, or
  if you set the `R2_*` variables by hand, add to the bucket's CORS rules that address, `GET`, `HEAD`,
  `PUT` and the headers `content-type`, `if-none-match` and `x-amz-checksum-sha256`.
- A shallow clone may not have the server's commit, so `server:upgrade` asks for `--force`.
- Outside a git checkout the "Deployed version" check cannot pass.
- After a deploy with local changes, `server:status` fails that check even from the same checkout:
  one set of changes cannot be compared with another.
- On Convex's free plan, what runs out first is 1 GB of outgoing traffic a month or 1 million
  function calls ([limits](https://docs.convex.dev/production/state/limits)). Videos do not count:
  they are served by R2.
- The linked project is per checkout. To manage another server, delete `CONVEX_DEPLOYMENT` from
  `apps/cloud/.env.local` and run `server:init` again.
- Every other variable is listed in
  [`apps/cloud/.env.example`](https://github.com/niway-dev/kaipu-record/blob/main/apps/cloud/.env.example);
  set one with `npx convex env set NAME --prod` from `apps/cloud`.
