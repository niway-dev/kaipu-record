---
title: "Step 01: prove the risky assumptions"
description: "Convex backend plan (ephemeral): spikes with go or no-go answers, and the Better Auth version bump."
sidebar:
  order: 1
---

**Branch:** `chore/convex-spikes` · **Depends on:** nothing. Questions 8, 11 and 12 also
need the test R2 bucket and Google client; without them, mark those three `pending credentials` and finish the
rest.

## Goal

Answer the questions below with running code before anything is built on them. Two outputs:

1. `spike-results.md` in this folder, committed to the **plan branch**: one section per question with the
   command, the output and the verdict.
2. A small pull request to `main` that bumps `better-auth` and `@better-auth/electron` together to `1.7.32`.

The spike code itself is thrown away. Keep it in a scratch directory outside the repository.

## Why the bump comes first

`@convex-dev/better-auth@0.13.1` requires `better-auth >=1.7.25 <1.8.0`; the catalog in the root
`package.json` has `1.7.12`. The old server, the web app and the desktop app all use that catalog entry, so a
regression must show up alone, not inside step 02. Read the Better Auth release notes between the two
versions and list in the pull request what touches sessions, account linking or the electron plugin.

Pin for the spike: `convex` 1.52.0, `@convex-dev/better-auth` 0.13.1, `@convex-dev/static-hosting` 0.2.2,
`aws4fetch` 1.0.20, `convex-test` 0.0.76.

## Questions

Use a local deployment where marked _local_; the others need the cloud development deployment.

| #   | Question                                                                                                                                                                                                                                                           | Pass when                                                                                                                 | If it fails                                                                                                   |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| 1   | _local._ Does Better Auth work behind `registerRoutes(http, createAuth)` without `cors` and without `crossDomain`, with cookies on the same origin?                                                                                                                | Sign-up, sign-in, `get-session` and sign-out work through `curl` with a cookie jar                                        | **No-go**: stop, report                                                                                       |
| 2   | _local._ Do `bearer({ requireSignature: true })` and the `@better-auth/electron` server plugin run on the Convex adapter? Neither is in Convex's [supported plugins list](https://labs.convex.dev/better-auth/supported-plugins).                                  | `/electron/token` exchanges a code for a session, `set-auth-token` comes back, and the bearer authenticates `get-session` | Try a thin route that issues a one-time token and verifies PKCE itself. Report the cost before going on       |
| 3   | _local._ Do `databaseHooks` and account linking behave as in `apps/server-hono/src/lib/account-linking.ts:196`? In particular, does `deleteMany` on `verification` with `value contains userId` work? That table has indexes only on `expiresAt` and `identifier`. | The pre-hijack scenarios of `account-linking.flow.test.ts:230` and `:317` pass                                            | Store the user id in an app-owned indexed table when the link starts, and delete by it                        |
| 4   | _local._ Is `session.cookieCache` off under the Convex plugin?                                                                                                                                                                                                     | A revoked session stops working on the next request                                                                       | Port `packages/infra-auth/src/config/live-session.ts`                                                         |
| 5   | _local._ Does oRPC's `OpenAPIHandler` from `@orpc/openapi/fetch` run inside an `httpAction` in the default runtime?                                                                                                                                                | A route with a path parameter, a JSON body and a 409 error works                                                          | Use a route table such as Rumik's `packages/convex-api/convex/lib/opsRoutes.ts:142` with the same Zod schemas |
| 6   | _cloud._ Does static hosting in app-owned root mode leave `/api/auth/*` and `/.well-known/*` alone, and serve deep links such as `/auth/desktop/done`?                                                                                                             | All three are right, and unknown `/api/x` answers JSON 404 when a prefix route is registered                              | **No-go for decision 3**: report                                                                              |
| 7   | _cloud._ Which header carries the caller's address, and can a caller forge it? Send your own `X-Forwarded-For`.                                                                                                                                                    | One hop is provably set by the platform                                                                                   | Rate-limit by account and email only, and record it                                                           |
| 8   | _local + R2._ Does the adapter in `packages/infra-storage/src/r2-storage.ts` sign inside a Convex action?                                                                                                                                                          | `PUT`, `HEAD`, `GET` and `DELETE` work on the test bucket; a second `PUT` to the same key is refused                      | Move signing to a `"use node"` action                                                                         |
| 9   | _local._ Do React Email and the Resend client bundle and render?                                                                                                                                                                                                   | A verification email renders in both languages                                                                            | Send from a `"use node"` internal action                                                                      |
| 10  | Can the pinned CLI set a variable from standard input: `printf %s "$V" \| npx convex env set NAME`?                                                                                                                                                                | The value is stored and appears in neither the arguments nor the output                                                   | Use `--from-file` with a `0600` temporary file, deleted afterwards                                            |
| 11  | _cloud._ Does an owner-scoped R2 token limited to one bucket allow list, put, head and delete?                                                                                                                                                                     | Yes                                                                                                                       | Document the smallest permission that does                                                                    |
| 12  | _cloud, desktop._ Does the full Google flow work: system browser, deployment page, `127.0.0.1` listener, exchange? A Node script may stand in for the app.                                                                                                         | A session token comes back                                                                                                | **No-go for decision 5**: report                                                                              |

## Boundaries

- Do not create `apps/cloud` or change `apps/server-hono` beyond what the bump needs.
- Never write a secret in the results. Redact tokens, keys, signed URLs and email addresses.
- Use only the test bucket and the test Google client. Never use the bucket in `apps/server-hono/.env`:
  production uses the same one.

## Verification

```bash
bun install
bun run check-types   # exit 0
bun run test          # exit 0
bun run verify        # exit 0 before the pull request
```

For the bump, `apps/server-hono/src/lib/desktop-auth.flow.test.ts` and
`apps/server-hono/src/lib/account-linking.flow.test.ts` must pass unchanged.

## Evidence

`spike-results.md`, plus the test output in the bump pull request. If any row marked **no-go** fails, the
commander stops and asks the owner; it does not choose a new design.
