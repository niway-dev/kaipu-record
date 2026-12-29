---
title: "Step 12: Kaipu Cloud on the new backend"
description: "Convex backend plan (ephemeral): production deployment, release workflows and a marketing-only website."
sidebar:
  order: 12
---

**Branch:** `feat/kaipu-cloud-cutover`, from `main` · **Depends on:** steps 05, 10 and 11 merged, and the owner
follow-ups marked "before 12".

## Goal

Kaipu Cloud becomes one more deployment of `apps/cloud`, released by CI like every other component. `kaipu.app` keeps only
the marketing site. Desktop builds point to the new server.

There are no users, so this is a switch, not a migration. The old API stays up until step 13 as the way back.

## Before starting

Confirm with the owner, and write the answers in the pull request:

1. The address: a custom domain (needs Convex Pro) or `<name>.convex.site`. It fixes the profile identity and Google's
   redirect URI. With a custom domain, `SITE_URL` is that domain; follow
   [Convex's guide](https://docs.convex.dev/production/custom-domains) for overriding the built-in URLs.
2. The secrets are in Infisical and in the GitHub `production` environment.
3. The Access _Bypass_ policy for `/internal/flag-decisions` exists.

## 1. Release component `cloud`

Follow the shape of `ops`, the newest component:

- `release-please-config.json` and `.release-please-manifest.json`: `apps/cloud`, component `cloud`, tag `cloud-v*`
- `.github/workflows/release-cloud.yml`, modelled on `release-ops.yml`: verify, then deploy in the `production` environment with
  `CONVEX_DEPLOY_KEY`, then check discovery and health
- `scripts/verify-release.sh:9-21`, `scripts/check-workflow-eligibility.ts` (its tables list every component; `:324` and `:1537`
  show the `ops` rows), `.github/workflows/pr-checks.yml:40-48,823-857`, `scripts/security-gate.test.ts`
- Pull requests build `apps/cloud` but never deploy it

The workflow sets no secret on Convex. Values are set once from Infisical by an owner-run command, documented in
`apps/cloud/README.md`.

## 2. Kaipu Cloud's settings

`SIGNUP_MODE=open`, `PLANS_ENFORCED=true`, `STORAGE_QUOTA_ENFORCED=true`, `EMAIL_PROVIDER=resend` with Kaipu's sender and reply
address, Google, R2, `OPS_API_SECRET`, `OPS_URL`, `ADMIN_USER_IDS`, `SERVER_NAME="Kaipu Cloud"`.

**The first three matter most:** forgetting the quota flags gives everyone unlimited storage. `release-cloud.yml` must fail if
discovery reports `signup` other than `open`. The smoke test below proves the quota.

## 3. Marketing site

In `apps/web-hono`, remove `routes/auth/**`, `routes/_authenticated/**`, `routes/{account,recordings}.tsx`,
`routes/api/{auth,v1}/$.ts`, `components/{auth,account,dashboard,desktop-auth}`, `lib/{api-fetch,home-redirect,orpc-client}` and the
session-cookie code in the landing navigation and `routes/__root.tsx:45,108`. Remove the API service binding from
`wrangler.jsonc`, then run `wrangler types`.

"Sign in" links to the new server. `/auth/*`, `/dashboard/*`, `/account` and `/recordings` redirect there with 302; keep the query
only for paths in a fixed list. Keep `routes/ingest/$.ts`, the legal pages, and `legacy-redirects.test.ts`, extended.

## 4. Desktop

Set `MAIN_VITE_SERVER_URL` and `MAIN_VITE_WEB_URL` to the new address in `.github/workflows/{ci-desktop,pr-checks,release-desktop}.yml`,
`.env.example`, `scripts/{build-mac-local,ui-catalog-remote}.sh`, `.claude/skills/verify/SKILL.md:127` and Infisical.

## 5. Order in production

1. Deploy `cloud` and run the smoke test.
2. Release `ops`, which now uses HTTP. Check the people list and a flag.
3. Release `web`.
4. Release `desktop`. The freeze ends here.

Each release is started by the owner merging its release pull request. **Never merge or tag from this step.**

**Going back** before step 13: release the previous `web` and `ops` tags and hold the desktop release. Nothing in the old system has
been changed.

## Smoke test in production

| Check                                             | Expected                                  |
| ------------------------------------------------- | ----------------------------------------- |
| Discovery                                         | `signup: "open"`, Google on, uploads on   |
| New account by email                              | The email arrives; the link verifies      |
| Google from the packaged desktop app, macOS       | The browser returns to the app            |
| Upload close to 1 GB from the packaged app, macOS | Completes. Never run there before         |
| Playback and seek on the web                      | `206` answers from R2                     |
| Free account above 250 MB                         | Refused with today's message              |
| Delete                                            | The object is gone from R2 after the cron |
| Ops: find a user, target a flag                   | The desktop app sees it after a restart   |
| Cron logs after one hour                          | All jobs ran, no errors                   |

## Boundaries

- Do not delete `apps/server-hono`, the databases or any DNS record: step 13 and the owner do that.
- No visual change to the marketing pages beyond the links.

## Verification

```bash
bun run check-workflows
bun run verify
bun run verify:release cloud
bash scripts/deploy-worker.sh apps/web-hono --dry-run
git grep -nE "api\.kaipu\.app" -- apps/web-hono apps/kaipu-record .github   # no output
```

## Evidence

The smoke table filled in, with who ran each row. Anything not run is marked "not run". Links to the release runs. Captures of the
landing navigation before and after.
