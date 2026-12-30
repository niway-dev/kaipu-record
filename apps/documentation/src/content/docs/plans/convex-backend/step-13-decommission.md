---
title: "Step 13: remove the old backend and write the feature docs"
description: "Convex backend plan (ephemeral): delete the Hono API, Neon and Drizzle, and record the lasting decisions."
sidebar:
  order: 13
---

**Branch:** `chore/remove-old-backend`, from `main` · **Depends on:** step 12 with its smoke table complete, and the owner's word
that the way back is no longer needed.

## Goal

Leave one backend in the repository, and documentation that describes it. This is a deletion: it changes no behaviour.

## 1. Delete

- `apps/server-hono`, `packages/infra-db`
- `packages/infra-auth`. Its four modules (`base-config`, `functions`, `live-session`, `password`) belong to the old stack. If the spike made
  step 02 port `live-session`, it already lives in `apps/cloud`.
- `packages/infra-storage/scripts/r2-{expiry,ticket}-spike.ts`; the `accountId` option kept for the old server
- Workflow `ci-api.yml` and its checks. The `api` release component and `release-api.yml` are removed earlier, by
  `chore/retire-api-release` in the address plan (see step 12); confirm that nothing of them is left
- Every `package.json` entry that still depends on a deleted package. On `main`, `apps/web-hono/package.json` lists `@kaipu/infra-db` and
  `server-hono`; the address plan should have removed both,
  and `src/lib/orpc-client.ts`, which imports from `server-hono`
- Root `package.json`: `dev:server-hono`, `db:*`, `plan`, `test:integration`, and catalog entries nobody uses (Drizzle, Neon). Then
  `bun install` to update the lockfile
- `turbo.json` database tasks; the old targets in `scripts/{env-pull,require-env,setup-dev}.sh`; the old schemas in `packages/infra-env`
- Old entries in `.oxfmtrc.json`, `.oxlintrc.json`, `.cursorrules`, `.cursor/rules/backend.mdc`

**Keep `packages/infra-cloudflare`:** the website's proxy to Convex uses it.

Prove each deletion is unused before making it. Hono itself stays: `apps/ops` uses it.

## 2. Documentation

Use the `cs-document-feature` format. Create under `apps/documentation/src/content/docs/features/`:

| Page                  | Holds                                                                                                                            |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `convex-backend.md`   | The layout of `apps/cloud`; HTTP instead of the Convex client; actions and one mutation per write; crons; `kaipu.app` as a proxy |
| `storage-adapters.md` | The storage port, direct transfers, tickets, configurable endpoint                                                               |
| `self-hosting.md`     | Started in step 11: add sign-up, email and limit decisions, the hosting choice, upgrades                                         |
| `server-profiles.md`  | Origin as identity, isolation, restart on switch, what depends on the server                                                     |

Rewrite in place the decisions listed in the commander under "Recorded decisions this plan changes": `authentication-hardening`,
`desktop-browser-sign-in`, `ops-panel`, `plans`, `workspace-directory`, `cloud-transfers`. Keep each bullet's shape: decision, reason, rejected option,
_Reopen when_. Do not keep the superseded text; git has it.

Also update `CLAUDE.md` (architecture, client-server section, secrets, commands), `README.md`, `CONTRIBUTING.md`,
`.claude/{ai-context,architecture,briefings}.md`, `.hermes.md`, `.github/wachiman.md`, and the docs pages under `architecture/`, `backend/`,
`briefings/`, `deployment/`, `stack/` and `commands.md` that describe the old backend. Delete pages about removed parts instead of marking them old. In
`backlog/`, fix only the statements that are now false.

If two or more invariants now cover three or more features (for example, "video bytes never pass through the server"), put them in the
architecture page.

## 3. Delete the plan

If the plan was merged to `main`, delete `apps/documentation/src/content/docs/plans/convex-backend/`. If it stayed on its branch, tell the owner that its
draft pull request can be closed.

## Boundaries

- No refactor of the code that stays.
- Do not touch Neon, Cloudflare, DNS or Infisical. List them for the owner, in this order: stop the API Worker, remove `api.kaipu.app`, delete the Neon
  project, rotate the old secrets, remove their entries from Infisical.
- `CHANGELOG.md` files stay as they are.

## Verification

```bash
git grep -nE "server-hono|infra-db|infra-auth|drizzle|neondatabase|DATABASE_URL" -- . ':!**/CHANGELOG.md' ':!bun.lock'
```

Every line left must be history on purpose, such as a dated audit or backlog note. List them in the pull request.

```bash
bun install --frozen-lockfile
bun run verify
bun run --filter documentation build   # exit 0, no broken page
bash scripts/deploy-worker.sh apps/web-hono --dry-run
bash scripts/deploy-worker.sh apps/ops --dry-run
```

Then run `bun run server:init --dry-run` from a clean clone: the guide must work without the deleted parts.

## Evidence

The search output with its classification, the full `verify` output, the number of files and lines removed, and the list of what is left for the owner.
