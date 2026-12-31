---
title: "Step 02: apps/cloud and Better Auth"
description: "Convex backend plan (ephemeral): the Convex app, its schema and authentication with every existing guard."
sidebar:
  order: 2
---

**Branch:** `feat/cloud-auth`, bottom of the Backend stack · **Depends on:** step 01. Read
`spike-results.md` first: where it chose a fallback, the fallback wins over this file.

## Goal

Create `apps/cloud`, a Convex app with Kaipu's schema and Better Auth. At the end, a local deployment can
create an account, verify it, sign in with email or Google, link and unlink Google, and exchange a desktop
code for a session. No storage and no `/api/v1` yet.

This is where the security of every self-hosted server is decided. The guards in `apps/server-hono` exist
because of real attacks; losing one in the move is the main risk.

## Files to create

```text
apps/cloud/
  package.json, tsconfig.json, vitest.config.ts, .env.example, README.md
  convex/
    convex.config.ts      defineApp() + betterAuth
    schema.ts             all app tables, including the ones step 03 uses
    auth.config.ts, auth.ts, http.ts
    lib/env.ts            the only file that reads process.env
    lib/account-linking.ts, lib/auth-rate-limit.ts, lib/signup-gate.ts
    lib/email.ts, lib/events.ts, lib/hash.ts, lib/csrf.ts
    users.ts              lookups and the user-deletion cascade
    crons.ts              prune expired rate-limit and verification rows
    _generated/           committed, so CI type-checks without a deployment
  tests/
```

Package name `@kaipu/cloud`, private. Type check with `bun ../../scripts/tsc7.ts --noEmit`, like the others.

## Exemplars

- Rumik `packages/convex-api/convex/auth.ts:72` (`authEnvFor`: `createAuth({})` runs while `http.ts`
  loads, so it must not throw on a fresh deployment) and the `createAuth` below it. **Do not copy
  `crossDomain` or `cors: true`**: Rumik's web app is on another origin, ours is not.
- Rumik `packages/convex-api/convex/lib/authRateLimit.ts:29` and `packages/convex-api/vitest.config.ts`.
- Kaipu `apps/server-hono/src/lib/auth.ts`, `apps/server-hono/src/lib/account-linking.ts:196`,
  `packages/infra-auth/src/config/base-config.ts:20`.

## Requirements

### Environment (`convex/lib/env.ts`)

Parse with Zod when a request runs, never when a module loads.

| Variable                                   | Default when unset                                                                 |
| ------------------------------------------ | ---------------------------------------------------------------------------------- |
| `BETTER_AUTH_SECRET`                       | none; requests fail closed. At least 32 characters                                 |
| `SITE_URL`                                 | `CONVEX_SITE_URL`. The public origin: Better Auth base URL, email links, discovery |
| `SERVER_NAME`                              | the host name                                                                      |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Google sign-in off. Only one of them set is an error                               |
| `EMAIL_PROVIDER`                           | `none`. `resend` needs `RESEND_API_KEY` and `AUTH_EMAIL_FROM`                      |
| `AUTH_EMAIL_REPLY_TO`                      | none. Kaipu's own addresses must not stay in the code as defaults                  |
| `SIGNUP_MODE`, `SIGNUP_ALLOWED_EMAILS`     | `allowlist` and empty: nobody can sign up                                          |
| `ADMIN_USER_IDS`                           | empty                                                                              |

### Schema

Port the tables of `packages/infra-db/src/schema/{cloud,subscription,workspace-directory}.ts`, plus
`rateLimits` and `accountNotices`. Times are numbers in milliseconds. Indexes, at least:

- `cloudAssets`: `[userId, assetId]`; `[userId, hasCurrentRevision, createdAt, assetId]`
- `cloudRevisions`: `[userId, intentKey]`, `[storageKey]`, `[userId, assetId]`, `[userId, status]`,
  `[status, ticketExpiresAt]`
- `cloudStorageAccounts`, `subscriptions`: `[userId]`; `cloudPurge`: `[status, createdAt]`
- `workspaceDirectoryEntries`: `[userId, workspaceId]`

Convex has no unique constraint. Every write that relied on one reads through the index first, in the same
mutation. State this in a comment on the schema.

### Authentication: everything that must survive the move

- [ ] **Account-claim guard** (`account-linking.ts:196-270`): when Google proves an email that belongs to an
      unverified account, delete sessions, pending links and unverified credentials, delete sessions again,
      then record the notice. If the cleanup fails, the sign-in fails.
- [ ] `accountOptions` as today, including `encryptOAuthTokens: true`; Google with `prompt: select_account`
      and `disableIdTokenSignIn`.
- [ ] Email: verification 24 h, reset 1 h, `revokeSessionsOnPasswordReset`, no auto sign-in after
      verification, language from `Accept-Language`. A send failure never reveals whether an account exists.
- [ ] `bearer({ requireSignature: true })` added explicitly, and the electron plugin from
      `apps/server-hono/src/lib/desktop-auth.ts`.
- [ ] **Unsigned bearer tokens are refused.** The Convex plugin installs its own `bearer()`, which accepts a
      bare session id even with `requireSignature: true`
      ([spike question 2](/plans/convex-backend/spike-results/)). Guard the HTTP routes, with a test that a
      bare id gets no session and a signed token does.
- [ ] Trusted origins: `SITE_URL` and `kaipu-record://app`. The desktop main process sends that origin for
      email sign-in; without it Better Auth answers `MISSING_OR_NULL_ORIGIN`.
- [ ] Cookies `httpOnly`, `SameSite=Lax`, `Secure` on https.
- [ ] CSRF check from `apps/server-hono/src/middleware/csrf.ts`, moved with its tests.
- [ ] Better Auth's default password hasher. Do not port the custom scrypt.
- [ ] `triggers.user.onDelete`: delete the user's app rows and enqueue a `cloudPurge` job.
- [ ] `logEvent` with the rule in `apps/server-hono/src/lib/events.ts`: ids and counts only.

### Rate limits

Counters live in `rateLimits`, keyed by route and a hash of the caller address found in the spike. Keep
today's numbers from `base-config.ts:20-98`:

| Route                                                 | Limit         |
| ----------------------------------------------------- | ------------- |
| default                                               | 100 per 10 s  |
| `/sign-in/email`                                      | 5 per 60 s    |
| `/sign-up/email`                                      | 10 per hour   |
| `/request-password-reset`, `/send-verification-email` | 5 per hour    |
| `/reset-password`                                     | 10 per 15 min |
| `/electron/token`, `/electron/transfer-user`          | 10 per 60 s   |
| `/get-session`                                        | no limit      |

Rumik limits only four routes; cover all of these.

### Sign-up gate

A `databaseHooks.user.create.before` hook covers email and Google alike. Compare normalised emails. Answer
422 with code `SIGNUP_NOT_ALLOWED`: Better Auth turns a 403 on sign-up into a fake success (Rumik
`packages/convex-api/convex/auth.ts`, comment in `assertSignupAllowed`).

With `EMAIL_PROVIDER=none` the server cannot prove who owns an address. An allow-listed address could be
claimed by whoever signs up first, so the CLI (step 11) tells the operator to create their account at once.

## Threat notes for the reviewer

A bare session id accepted as a bearer token; forged `X-Forwarded-For`; a squatter registering a victim's email before their first Google sign-in; a link
started before the claim and finished after it; codes or tokens in logs; sign-up answers that reveal which
addresses are allowed or registered.

## Boundaries

- Do not touch `apps/server-hono`, `apps/web-hono` or the desktop app.
- No Convex function is public except the auth routes: everything else is `internal*`.
- No `postinstall`. No `.dev.vars`. No secret in `.env.example`.

## Spike results that apply here

- The rate-limit address is `x-forwarded-for`, set by the platform; forged values are stripped
  ([question 7](/plans/convex-backend/spike-results/)). Key limits by route and caller address only, as `apps/server-hono` does:
  a limit keyed by email would let anyone lock a known address out.
- Keep `@react-email/render` at the lockfile's 1.4.0: 1.0.5 did not bundle
  ([question 9](/plans/convex-backend/spike-results/)).

## Verification

```bash
cd apps/cloud && npx convex dev --once   # local deployment, exit 0
bun run --filter @kaipu/cloud check-types
bun run --filter @kaipu/cloud test
bun run verify
```

Port the scenarios of `account-linking.flow.test.ts`, `account-linking.test.ts` and
`desktop-auth.flow.test.ts`; list in the pull request any that has no counterpart and why. Add tests for each
rate-limited route, a forged address header, the gate with email and with Google, one Google variable
missing, and a fresh deployment with no variables (loads, then fails closed).

## Evidence

Test output, and a `curl` transcript on a local deployment: sign-up refused, sign-up allowed, sign-in,
`get-session` by cookie and by bearer, sign-out. Redact tokens.
