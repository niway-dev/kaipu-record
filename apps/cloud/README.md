# @kaipu/cloud

The Kaipu server as one [Convex](https://www.convex.dev) deployment: database, Better Auth, cloud
storage on R2 and the web app it serves. It also serves `/api/v1` and `/.well-known/kaipu.json`.
Kaipu Cloud is this deployment behind the website at `kaipu.app` (`apps/web-hono`), from the
owner's `cloud-v*` and `web-v*` releases on. `apps/server-hono` is the old API.

## Run it locally

```bash
bun run dev:cloud   # from the root: `convex dev` and the web app on http://localhost:5173
```

The first run asks you to log in to Convex or to run a local deployment. To skip the account
altogether, prefix the command with `CONVEX_AGENT_MODE=anonymous`. The CLI writes `.env.local`
(ignored by git) with the deployment's URLs; `VITE_CONVEX_SITE_URL` (or `CONVEX_SITE_URL`) is the
one that serves `/api/*`, and the web app's dev server proxies `/api` and `/.well-known` to it. Set
`SITE_URL=http://localhost:5173` on that deployment, so sign-in requests from the dev server pass
the origin check.

### Behind the website, as Kaipu Cloud runs

A self-hosted server needs none of this. To have `apps/web-hono` (`http://localhost:3001`) in front
of the local deployment:

```bash
cd apps/cloud
npx convex env set SITE_URL http://localhost:3001
npx @convex-dev/static-hosting upload --build   # the account pages the website passes on
```

Then, with `KAIPU_API_URL=http://127.0.0.1:3211` in `apps/web-hono/.env`, run
`bun run dev:web-hono` from the root. Without that line the website talks to the **production**
deployment.

## Configure it

Variables are stored on the deployment. [`.env.example`](.env.example) lists all of them.

```bash
openssl rand -base64 32 | npx convex env set BETTER_AUTH_SECRET
npx convex run accessRules:invite '{"emails":["you@example.com"]}'
```

For a production deployment, run
`npx convex run --prod accessRules:invite '{"emails":["you@example.com"]}'`.

Without `BETTER_AUTH_SECRET`, or with half of a pair such as the Google client, every auth request
answers `503 SERVER_NOT_CONFIGURED` and the deployment's logs name the variable.

## Limits

With no variable set, the server enforces nothing: every account has the paid features and storage
has no cap.

| Variable                 | `true`                                                 |
| ------------------------ | ------------------------------------------------------ |
| `PLANS_ENFORCED`         | Paid features come from the account's subscription row |
| `STORAGE_QUOTA_ENFORCED` | Storage is capped by plan: 250 MB free, 15 GB paid     |

Any value other than `true` or `false` makes `/api/v1` answer 503, except `/api/v1/health`. Until
billing exists, give an account the paid plan by hand:

```bash
npx convex run subscriptions:grantManual '{"email":"you@example.com"}'
npx convex run subscriptions:revokeManual '{"email":"you@example.com"}'
```

## Storage

Set `R2_ENDPOINT`, `R2_BUCKET`, `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY`, all four or none.
With none, uploads are unavailable and the cleanup jobs log that they skipped. With some, they
fail and name the missing ones. In both cases the routes that move objects answer 503, and
discovery reports `cloudUploads: false`. Give each deployment its own bucket.

The same upload path is also a set of internal functions, for an operator:

```bash
npx convex run cloud/operations:createIntent '{"userId":"…","input":{…}}'  # returns the ticket
npx convex run cloud/operations:confirm '{"userId":"…","assetId":"…","revisionId":"…"}'
npx convex run cloud/operations:downloadUrl '{"userId":"…","assetId":"…"}'
npx convex run cloud/operations:remove '{"userId":"…","assetId":"…"}'
npx convex run cloud/access:setUploadsEnabled '{"enabled":false}'  # stop new uploads
```

`input` follows `createUploadIntentSchema` in `@kaipu/domain`.

| Job (`cloud/sweeps`)         | Every      | What it does                                            |
| ---------------------------- | ---------- | ------------------------------------------------------- |
| `releaseExpiredReservations` | 15 minutes | Frees the space of uploads that were never confirmed    |
| `retryPendingDeletes`        | 15 minutes | Finishes deletes that were deferred or failed           |
| `purgeAccountObjects`        | hour       | Removes the objects of deleted accounts                 |
| `sweepOrphanObjects`         | day        | Removes objects that no revision names, after 3 h 5 min |

A deleted account's purge stays `pending` in `cloudPurge` for 3 h 5 min, while an upload link signed
before the deletion can still write, and is then checked once more. A purge that fails 10 times
stays `pending` with its last error.

## Ops panel

The operator panel (`apps/ops`) calls this server over HTTPS with
`Authorization: Bearer <OPS_API_SECRET>`, the same value on each side. Feature switches,
per-person grants and invitations live in the Admin Kit Convex component (`components.adminKit`).
The kit's People and Features routes are mounted under `/api/admin-kit/*`; `GET /api/v1/flags` and
the sign-up gate read the component directly.

| Variable           | What it does                                                                                         |
| ------------------ | ---------------------------------------------------------------------------------------------------- |
| `OPS_API_SECRET`   | 32 characters or more. Without it `/ops/v1/*` answers 404 and `/api/admin-kit/*` answers 401         |
| `ADMIN_KIT_TOKEN`  | Optional, 32+ characters. A separate operator token for the Admin Kit CLI, shown as `token:operator` |
| `ADMIN_KIT_SECRET` | Optional, 32+ characters. Signs the kit's own links; falls back to `OPS_API_SECRET`                  |

```bash
openssl rand -base64 32 | npx convex env set OPS_API_SECRET
```

The panel needs the same secret: read it back with `npx convex env get OPS_API_SECRET`.

A server with no panel sets none of them. `OPS_API_SECRET` is an operator token too, recorded as
`token:ops` in the Admin Kit audit trail. Check the mounted routes with:

```bash
bunx niway-admin-kit doctor --url https://<deployment>.convex.site
```

Deleting an account also removes its feature grants and its invitation from the component.

## Operating it

- **Sign-up is closed by default.** Invite addresses with
  `npx convex run accessRules:invite '{"emails":["you@example.com"]}'`, or set `SIGNUP_MODE=open`.
  With `EMAIL_PROVIDER=resend` each new invitation is emailed with the sign-up link.
- **With `EMAIL_PROVIDER=none` nobody proves who owns an address.** Whoever signs up first with an
  invited address gets it, so invite your own address and create your account right away. There is
  no password reset either.
- **The caller address comes from `X-Forwarded-For`.** Convex Cloud sets it. If you host the
  backend yourself, put it behind a proxy that sets or appends that header. Without one, every
  caller shares a single rate limit bucket, and a caller who sends the header picks their own.
  A website that proxies to the server can name the visitor instead, by holding the same
  `WEB_PROXY_SECRET` (optional, 32 characters or more; `.env.example`).
- **Rate limits are per route and caller address**, never per email address, so nobody can lock
  an account out by knowing its address.

## Web app

`src/` is a static single-page app: no server rendering and no Convex client. It calls `/api/auth/*`
and `/api/v1/*` on its own origin with the session cookie, and reads what the server offers from
`/.well-known/kaipu.json` when it starts, so nothing about a server is built into the bundle.

- `convex/http.ts` serves it last, after the auth routes, discovery, `/api/v1` and the JSON 404 for
  `/api/` and `/ops/`.
- Publish it with `npx @convex-dev/static-hosting upload --build` (development deployment) or
  `npx @convex-dev/static-hosting deploy` (functions and web app, production).
- The page's policy is a `<meta>` tag in `index.html`, because the hosting sets no headers. It
  allows no inline script or style. A `<meta>` tag cannot forbid framing, so the app renders
  nothing inside a frame (`src/lib/framed.ts`); a page meant to be embedded has to exempt itself.
- Signed-in pages: `/videos`, `/videos/<assetId>`, `/account` and `/account/storage`. They call
  the typed client of `@kaipu/api-contract` and add no route of their own.
- The player's address is signed for ten minutes. On a playback error it asks for a new one and
  carries on from the same second; a second failure says so. The address stays in the component:
  never in the page's URL, storage or a log. No `crossorigin` on the media, so the bucket needs no
  CORS rule for playback.
- Download uses `attachmentUrl`, the same object signed with `response-content-disposition`,
  because a browser ignores `download` on another origin.
- A server with no cap (`capacityBytes` null) shows used space only. A cap of 0 is a real cap.
- A server with no bucket (discovery's `capabilities.cloudUploads` false) says uploads are not set
  up, and asks for no signed address.
- StyleX theme files (`*.stylex.ts`) are imported by relative path: the compiler does not follow
  the `@/` alias.

## Develop

```bash
bun run --filter @kaipu/cloud check-types
bun run --filter @kaipu/cloud test     # server (convex-test) and web (jsdom): no deployment needed
bun run --filter @kaipu/cloud build    # the web app, into dist/
bun run --filter @kaipu/cloud codegen  # after adding or renaming a module; commit convex/_generated
```

`bun run dev` at the root does not start this app. Use `bun run dev:cloud`.

Rules of the code:

- `convex/lib/env.ts` is the only file that reads `process.env`.
- No function is public except the auth routes; the rest are `internal*`.
- Server-side calls to `auth.api.getSession` with the caller's headers go through
  `withoutUnsignedBearer` (`convex/lib/bearer.ts`): the Convex plugin accepts a bare session id as
  a bearer token.
- Module names are camelCase: Convex refuses a hyphen in a path.
