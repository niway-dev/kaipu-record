---
title: CI/CD pipelines — releases & deploys
description: How desktop, web, ops and cloud are versioned, tagged and deployed to Cloudflare from GitHub Actions, and which Environments hold the secrets.
lastVerified: 2027-01-02
paths:
  - .github/workflows/release-desktop.yml
  - .github/workflows/release-web.yml
  - .github/workflows/release-ops.yml
  - .github/workflows/release-cloud.yml
  - .github/workflows/release-please.yml
  - .github/workflows/pr-checks.yml
  - .github/dependabot.yml
  - scripts/deploy-worker.sh
  - scripts/wrangler-pinned.sh
  - apps/web-hono/wrangler.jsonc
  - apps/server-hono/wrangler.jsonc
  - apps/ops/wrangler.jsonc
---

## What it does

The monorepo ships four independent deployables, each versioned and released by its own tag. There
is no `production` branch. Each release workflow also has a `workflow_dispatch` trigger.

| Component | Tag pattern      | Workflow              | Target                                                 |
| --------- | ---------------- | --------------------- | ------------------------------------------------------ |
| Desktop   | `desktop-v*.*.*` | `release-desktop.yml` | macOS, Windows, Linux builds → R2 + one GitHub Release |
| Web       | `web-v*.*.*`     | `release-web.yml`     | Worker `kaipu-web` → `kaipu.app` and `www.kaipu.app`   |
| Ops       | `ops-v*.*.*`     | `release-ops.yml`     | Worker `kaipu-ops` → `ops.kaipu.app`                   |
| Cloud     | `cloud-v*.*.*`   | `release-cloud.yml`   | Convex production deployment of `apps/cloud`           |

## How it works

1. `release-please.yml` keeps a release pull request per component. Merging it bumps that app's
   version and creates the tag. Verification around it is in [Release pipeline](/deployment/release-pipeline/).
2. Every tag workflow starts with `verify:release <component>` on the tagged SHA.
3. Web and ops write `worker-secrets.json`, then run `scripts/deploy-worker.sh <app>`, which
   calls `wrangler deploy --secrets-file` via `scripts/wrangler-pinned.sh` (wrangler 4.148.0): code
   and secrets go live as one version. Web sets `VITE_PUBLIC_DOWNLOAD_URL=https://updates.kaipu.app`.
   Ops first runs a config guard (rejects `REPLACE_ME`, `ACCESS_JWKS_JSON`, missing `ops.kaipu.app`
   route, `workers_dev`/`preview_urls` not false, wrong `vars.OPS_ORIGIN`, non-bare-https
   `vars.KAIPU_API_URL`, or empty/short required secrets), writes `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`,
   `OPERATOR_EMAILS` and `OPS_API_SECRET` (from `CLOUD_OPS_API_SECRET`), and deploys the stateless
   Worker with no migrations (setup in [ops panel](/features/ops-panel/)). Cloud sets its variables
   and deploys with `CONVEX_DEPLOY_KEY` ([Infisical → GitHub → Convex](/deployment/secrets-layout/)).
4. Desktop builds per OS and publishes once to the `kaipu-bucket` R2 bucket behind
   `updates.kaipu.app`. macOS signing is in [macOS build signing](/deployment/macos-build-signing/).
5. After a desktop release, recount the UI catalog manually:
   `cd apps/kaipu-record && bun run ui-catalog:remote --sha desktop-v<version> && bun run ui-catalog:publish --push`
   ([UI state catalog](/features/ui-state-catalog/)).

`kaipu-web` passes account requests to the Convex deployment named by `KAIPU_API_URL` in its
`wrangler.jsonc` (not a secret; a local `.env` overrides it), and its release refuses to deploy without `CLOUD_WEB_PROXY_SECRET`. See [PR checks](/deployment/pr-checks/).

## Contracts

The repository is public, so GitHub Environments are the boundary around secrets.

| Environment  | Declared by                                         | Holds                                |
| ------------ | --------------------------------------------------- | ------------------------------------ |
| `production` | the four release workflows and `release-please.yml` | deploy, runtime and signing secrets  |
| `testing`    | the desktop E2E job in `pr-checks.yml`              | the public desktop `MAIN_VITE_*` URL |

- **A `pull_request` job never declares `production`.** Values a PR job needs go in `testing`.
- **Dashboard settings outside the repo** (inspected 2026-10-06, not re-checkable from code):
  `production` accepts `main` and `desktop-v*`, `web-v*`, `api-v*` (plus `ops-v*` and `cloud-v*`, required), with
  admin bypass off; `main` requires a PR and `Release candidate verified`, blocking force pushes and
  deletion; fork PRs wait for approval; secret scanning, push protection and Dependabot alerts are on.
  Audit: [public-repo-production-protection](https://github.com/csdev19/general-knowledge/blob/main/monorepos/public-repo-production-protection.md).
- **Least-privilege tokens:** workflows default to `contents: read`; jobs needing more declare it. The
  repository's default workflow token is read-only and cannot approve PRs.
- **Actions and reusable workflows are pinned to a full commit SHA** with a version comment.
- **Dispatch inputs are untrusted:** validate them first; never interpolate `${{ inputs.* }}` or `${{ github.event.* }}` inside `run:`.

## Decisions

- **The old API is not released any more:** Kaipu Cloud replaces `apps/server-hono`. Its code and
  checks stay, and the Worker `kaipu-api` keeps running until the owner stops it. _Rejected:_ keeping
  its release component, which reopens a release pull request. _Reopen when:_ the old API is developed again.
- **One tag line per component:** each ships without the others. _Rejected:_ a `production` branch.
  _Reopen when:_ two components must always ship together.
- **Secrets travel with the deploy:** the action's `secrets:` input deploys old code with new
  secrets first, which Cloudflare refuses once an uploaded version is not deployed
  (`web-v0.9.0`). _Rejected:_ that input. _Reopen when:_ wrangler drops `--secrets-file`.
- **One deploy script, dry-run on the release candidate:** `cloudflare/wrangler-action` resolves
  wrangler with `npx` inside the app, so `server-hono`'s 4.63.0 shadowed the pin (`api-v0.5.0`).
  _Rejected:_ the action for deploys. _Reopen when:_ the workspace wrangler has `--secrets-file`.
- **Ops uses its own Access secrets and the shared link secret:** `release-ops.yml` writes
  `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `OPERATOR_EMAILS` and `OPS_API_SECRET` (from
  `CLOUD_OPS_API_SECRET`), never `server-hono`'s or Cloud's `BETTER_AUTH_SECRET`. _Rejected:_ shared
  auth secrets or a local ops session secret. _Reopen when:_ ops merges into the API Worker.
- **Dependabot keeps the action pins current,** in one grouped PR a week after a 7-day cooldown: GitHub
  raises no alert for an action pinned to a SHA, so that PR is the only sign that a pin is old.
  _Rejected:_ Renovate, a second bot for the same result. _Reopen when:_ Dependabot stops updating pins.
- **No web previews:** `preview_urls` is `false` on every Worker, and switched off in Cloudflare since
  2026-12-31. Each release also made a public address that kept that version's production secrets, and
  the preview workflow ran twice. _Rejected:_ Cloudflare
  Access plus a token of its own, upkeep for a step nobody uses. _Reopen when:_ a release needs a look on
  the real edge first; [deploy environments](/backlog/deploy-environments/) has the options.
- **Production Workers answer only on `kaipu.app` hostnames:** zone rules (WAF, rate limits) do not reach
  `workers.dev`. `kaipu-api` is the exception until it stops. _Reopen when:_ a Worker needs no zone rule.
- **`RELEASE_PLEASE_TOKEN` is a PAT:** tags created with `GITHUB_TOKEN` trigger no workflow.

## Gotchas

- `--secrets-file` is additive and jobs drop empty values: emptying a GitHub secret revokes nothing.
  Removal requires a deliberate `wrangler secret delete`, which deploys a new version by itself. Do it
  last: drop the variable from the code, release, then delete. Cloudflare refuses secret
  edits while a newer version is uploaded but not deployed.
- The desktop upload needs R2's own S3 keys; `CLOUDFLARE_API_TOKEN` does not work for it.
- The desktop's `MAIN_VITE_SERVER_URL` must be `https://kaipu.app`: every build job refuses another
  value, because it names each user's profile ([server profiles](/features/server-profiles/)).
- `preview_urls` in `wrangler.jsonc` is applied only by a deploy; the dashboard switch acts at once. Keep both off.
- Cloudflare Access must stay in front of `ops.kaipu.app`. It is a dashboard setting.
