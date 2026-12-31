---
title: CI/CD pipelines — releases & deploys
description: How desktop, web, ops and cloud are versioned, tagged and deployed to Cloudflare from GitHub Actions, and which Environments hold the secrets.
lastVerified: 2026-12-30
paths:
  - .github/workflows/release-desktop.yml
  - .github/workflows/release-web.yml
  - .github/workflows/release-ops.yml
  - .github/workflows/release-cloud.yml
  - .github/workflows/release-please.yml
  - .github/workflows/preview-web.yml
  - .github/workflows/pr-checks.yml
  - scripts/deploy-worker.sh
  - scripts/wrangler-pinned.sh
  - scripts/migrate-ops-d1.sh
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
| Ops       | `ops-v*.*.*`     | `release-ops.yml`     | Worker `kaipu-ops` + D1 `kaipu-ops` → `ops.kaipu.app`  |
| Cloud     | `cloud-v*.*.*`   | `release-cloud.yml`   | Convex production deployment of `apps/cloud`           |

## How it works

1. `release-please.yml` keeps a release pull request per component. Merging it bumps that app's
   version and creates the tag. Verification around it is in [Release pipeline](/deployment/release-pipeline/).
2. Every tag workflow starts with `verify:release <component>` on the tagged SHA.
3. Web and ops write `worker-secrets.json`, then run `scripts/deploy-worker.sh <app>`, which
   calls `wrangler deploy --secrets-file` via `scripts/wrangler-pinned.sh` (wrangler 4.148.0): code
   and secrets go live as one version. Web sets `VITE_PUBLIC_DOWNLOAD_URL=https://updates.kaipu.app`.
   Ops first runs a config guard (rejects placeholder `database_id`, `ACCESS_JWKS_JSON`, missing
   `ops.kaipu.app` route, or empty required secrets), maps `OPS_BETTER_AUTH_SECRET` to
   `BETTER_AUTH_SECRET` alongside `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` and `OPERATOR_EMAILS`, and
   applies `apps/ops/migrations` via `scripts/migrate-ops-d1.sh` (setup in [ops panel](/features/ops-panel/)).
   Cloud sets its variables and deploys with `CONVEX_DEPLOY_KEY`
   ([Infisical → GitHub → Convex](/deployment/secrets-layout/)).
4. Desktop builds per OS and publishes once to the `kaipu-bucket` R2 bucket behind
   `updates.kaipu.app`. macOS signing is in [macOS build signing](/deployment/macos-build-signing/).
5. After a desktop release, recount the UI catalog manually:
   `cd apps/kaipu-record && bun run ui-catalog:remote --sha desktop-v<version> && bun run ui-catalog:publish --push`
   ([UI state catalog](/features/ui-state-catalog/)).

`kaipu-web` reaches `kaipu-api` via the `API_SERVICE` binding, so on a fresh Cloudflare account
the API Worker must exist first, deployed by hand: write `apps/server-hono/worker-secrets.json` with
its runtime values, then run `bash scripts/deploy-worker.sh apps/server-hono`.
See [Web preview](/deployment/web-preview/) and [PR checks](/deployment/pr-checks/).

## Contracts

The repository is public, so GitHub Environments are the boundary around secrets.

| Environment  | Declared by                                         | Holds                                |
| ------------ | --------------------------------------------------- | ------------------------------------ |
| `production` | the four release workflows and `release-please.yml` | deploy, runtime and signing secrets  |
| `preview`    | `preview-web.yml` (uploads a version only)          | Cloudflare token and account id      |
| `testing`    | the desktop E2E job in `pr-checks.yml`              | the public desktop `MAIN_VITE_*` URL |

- **A `pull_request` job never declares `production`.** Values a PR job needs go in `testing`.
- **Dashboard settings outside the repo** (inspected 2026-10-06, not re-checkable from code):
  `production` accepts `main` and `desktop-v*`, `web-v*`, `api-v*` (plus `ops-v*` and `cloud-v*`, required), with
  admin bypass off; `main` requires a PR and `Release candidate verified`, blocking force pushes and
  deletion; fork PRs wait for approval; secret scanning, push protection and Dependabot alerts are on.
  Audit: [public-repo-production-protection](https://github.com/csdev19/general-knowledge/blob/main/monorepos/public-repo-production-protection.md).
- **Least-privilege tokens:** workflows default to `contents: read`; jobs needing more declare it.
- **Actions and reusable workflows are pinned to a full commit SHA** with a version comment.
- **Dispatch inputs are untrusted:** `preview-web.yml` validates `ref` and `message` first; never
  interpolate `${{ inputs.* }}` or `${{ github.event.* }}` inside `run:`.

## Decisions

- **The old API is not released any more:** Kaipu Cloud replaces `apps/server-hono`. Its code and
  checks stay, and the Worker `kaipu-api` keeps running until the owner stops it. _Rejected:_ keeping
  its release component, which reopens a release pull request. _Reopen when:_ the old API is developed again.
- **One tag line per component:** each ships without the others. _Rejected:_ a `production` branch.
  _Reopen when:_ two components must always ship together.
- **Secrets travel with the deploy:** the action's `secrets:` input deploys old code with new
  secrets first, which Cloudflare refuses after `preview-web.yml` uploads an undeployed version
  (`web-v0.9.0`). _Rejected:_ that input. _Reopen when:_ wrangler drops `--secrets-file`.
- **One deploy script, dry-run on the release candidate:** `cloudflare/wrangler-action` resolves
  wrangler with `npx` inside the app, so `server-hono`'s 4.63.0 shadowed the pin (`api-v0.5.0`).
  _Rejected:_ the action for deploys. _Reopen when:_ the workspace wrangler has `--secrets-file`.
- **Ops uses its own four Worker secrets:** `release-ops.yml` never shares `server-hono`'s
  `BETTER_AUTH_SECRET`. _Rejected:_ shared auth secrets. _Reopen when:_ ops merges into the API Worker.
- **`RELEASE_PLEASE_TOKEN` is a PAT:** tags created with `GITHUB_TOKEN` trigger no workflow.

## Gotchas

- `--secrets-file` is additive and jobs drop empty values: emptying a GitHub secret revokes nothing.
  Removal requires a deliberate `wrangler secret delete`.
- Keep the wrangler pin in `preview-web.yml` equal to `scripts/wrangler-pinned.sh`.
- `release-web.yml` still ships `DATABASE_URL` because `webServerEnvSchema` requires it though no
  server function reads it. Drop it from the schema and release before deleting the Worker secret.
- The desktop upload needs R2's own S3 keys; `CLOUDFLARE_API_TOKEN` does not work for it.
- `kaipu-api`'s `workers.dev` URL is its public address for the desktop (`MAIN_VITE_SERVER_URL`).
  Keep `workers_dev` on until the API gets a custom domain and that value moves.
- Version URLs of `kaipu-web` run with production secrets; keep Cloudflare Access in front of them
  and of `ops.kaipu.app` (`workers_dev` and `preview_urls` stay `false`). Both are dashboard settings.
