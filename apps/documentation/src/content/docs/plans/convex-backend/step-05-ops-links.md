---
title: "Step 05: ops and Convex over HTTP"
description: "Convex backend plan (ephemeral): replace the two service bindings with HTTP and a shared secret."
sidebar:
  order: 5
---

**Branch:** `feat/ops-http-links`, from `main` · **Depends on:** step 04 merged.

## Goal

The ops panel (`apps/ops`) and the API call each other through Cloudflare service bindings. Convex cannot use
those, so both links become HTTPS with one shared secret, `OPS_API_SECRET`. The rest of ops stays: Worker, D1,
Cloudflare Access, its own Better Auth secret.

A Cloudflare Access service token is not an option: its assertion has no email claim and
`apps/ops/src/access.ts:106` requires one.

| Direction                | Today                                               | New                                                                                     |
| ------------------------ | --------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Ops looks up Kaipu users | `KAIPU_USERS` binding → `UserDirectory`             | `POST {KAIPU_API_URL}/ops/v1/users.findByEmail`, `/users.findByIds` and `/users.search` |
| API reads flag decisions | `OPS_FLAGS` binding → `FlagDecisions.read(userId?)` | `GET {OPS_URL}/internal/flag-decisions?userId=…`                                        |

Both send `Authorization: Bearer <OPS_API_SECRET>`.

## Files

- `apps/cloud/convex/lib/ops-routes.ts`, `convex/lib/ops-flags.ts`, `convex/http.ts`, `convex/lib/env.ts`
- `apps/ops/src/kaipu-people.ts`, `src/flag-decisions.ts`, `src/worker.ts`, `wrangler.jsonc`, tests
- `apps/documentation/src/content/docs/features/ops-panel.md` and `apps/ops/README.md`

## Exemplars

- Rumik `packages/convex-api/convex/lib/opsRoutes.ts:39` (`timingSafeEqualText`), `:51`
  (`authorizeOpsRequest`), `:142` (route table), and its test.
- Kaipu `apps/server-hono/src/user-directory.ts` and `apps/ops/src/kaipu-people.ts` for behaviour to keep.

## Requirements

**Convex side**

- `OPS_API_SECRET` unset: `/ops/v1/*` answers 404, as if it did not exist. This is the self-hosted case.
- Secret shorter than 32 characters: treated as unset, with one logged error.
- Wrong or missing bearer: 401. Compare in constant time. Rate-limit failures by address.
- `findByIds` accepts at most 100 ids. Answers carry only `id`, `email` and `name`.
- `GET /api/v1/flags` calls `OPS_URL` with a 1.5 s timeout. A timeout, a non-200 answer, invalid JSON or an
  unset variable all give `{ available: false, flags: {} }`. An ops outage never turns a flag on.

**Search people by text** (`/ops/v1/users.search`, same secret rules as the other two routes)

- Keep the behaviour of `apps/server-hono/src/user-directory.ts` and
  `packages/infra-db/src/repositories/user-directory.repository.ts`: trim; under 2 characters returns `[]`;
  email or name contains the text, case-insensitive; `%` and `_` are literal; ordered by email; at most 10;
  only `id`, `email`, `name`.
- Convex search indexes match words and prefixes, not the middle of an email, so do not use one. Page through
  the users and filter in code. This keeps the behaviour and costs one full read per search. **Reopen when**
  the user count makes that read approach a Convex transaction limit. Record it in `features/ops-panel.md`.

**Ops side**

- `apps/ops/src/kaipu-people.ts` gets `searchUsers`, calling that route, on the optional `searchUsers` of
  `niway-admin-kit`'s identity port (see `docs/features/provider-ports.md` in admin-kit). Bump
  `niway-admin-kit` in `apps/ops` to 1.2.0. With the port present, `GET /features/config` answers
  `peopleSearch: true` and the panel shows the picker.

- Turn `FlagDecisions.read` into a plain function and call it from `GET /internal/flag-decisions`. Delete the
  `WorkerEntrypoint`.
- Only that method and path skip the Access guard in `src/worker.ts:31`, and only to be checked against the
  secret instead. Match the exact path, not a prefix. Answers use `Cache-Control: no-store`.
- `kaipuPeople` takes an HTTP client. The list must still open, and "Remove" still work, when the lookup fails;
  keep that behaviour and its test.
- Remove the `services` entry from `wrangler.jsonc`. Add `KAIPU_API_URL` to `vars`. `OPS_API_SECRET` is a
  secret. If `apps/ops/.env.example` exists, add the names there without values.

**Deployment order.** The production ops Worker keeps running the old version until step 12. This change must not
be released earlier: with the binding gone, ops cannot name people until Kaipu Cloud is on Convex. Say so in
the pull request.

## Threat notes for the reviewer

The bypassed path is reachable from the internet once the owner adds the Access policy, so the secret is its
only protection. Check path normalisation (`//internal/…`, encoded slashes, trailing slash, `HEAD`), secrets
or emails in logs, and that the user id in the query string is not logged.

## Boundaries

- No change to ops' own sign-in, D1 schema or feature registry.
- Do not configure Cloudflare Access from code. The policy is an owner follow-up.
- `apps/server-hono` keeps its entrypoints until step 13.

## Verification

```bash
bun run --filter ops test && bun run --filter ops check-types
bun run --filter @kaipu/cloud test
bash scripts/deploy-worker.sh apps/ops --dry-run
bun run verify
```

`deploy-worker.sh` needs `apps/ops/worker-secrets.json`; CI creates an empty one
(`.github/workflows/pr-checks.yml:590`). Do the same locally and do not commit it.

Tests: 404 without a secret, 401 with a wrong one, a short secret, 101 ids, each flag failure mode, every other
ops route still needing Access. For search: it returns people, short text returns nothing, wrong secret is
refused, a failed lookup keeps the list usable.

## Evidence

Test output and the dry-run output. Captures of the ops people list with the API reachable and unreachable, and of the picker choosing a user.
