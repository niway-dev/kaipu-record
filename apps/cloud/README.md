# @kaipu/cloud

The Kaipu server as one [Convex](https://www.convex.dev) deployment: database, Better Auth and the
web app it serves. Storage and `/api/v1` are not here yet; `apps/server-hono` still serves
production.

## Run it locally

```bash
bun run dev:cloud   # from the root: `convex dev` and the web app on http://localhost:5173
```

The first run asks you to log in to Convex or to run a local deployment. To skip the account
altogether, prefix the command with `CONVEX_AGENT_MODE=anonymous`. The CLI writes `.env.local`
(ignored by git) with the deployment's URLs; `VITE_CONVEX_SITE_URL` is the one that serves
`/api/auth/*`, and the web app's dev server proxies `/api` and `/.well-known` to it. Set
`SITE_URL=http://localhost:5173` on that deployment, so sign-in requests from the dev server pass
the origin check.

## Configure it

Variables are stored on the deployment. [`.env.example`](.env.example) lists all of them.

```bash
openssl rand -base64 32 | npx convex env set BETTER_AUTH_SECRET
npx convex env set SIGNUP_ALLOWED_EMAILS you@example.com
```

Without `BETTER_AUTH_SECRET`, or with half of a pair such as the Google client, every auth request
answers `503 SERVER_NOT_CONFIGURED` and the deployment's logs name the variable.

## Operating it

- **Sign-up is closed by default.** Add addresses to `SIGNUP_ALLOWED_EMAILS`, or set
  `SIGNUP_MODE=open`.
- **With `EMAIL_PROVIDER=none` nobody proves who owns an address.** Whoever signs up first with an
  allow-listed address gets it, so create your own account right after you add it. There is no
  password reset either.
- **The caller address comes from `X-Forwarded-For`.** Convex Cloud sets it. If you host the
  backend yourself, put it behind a proxy that sets or appends that header. Without one, every
  caller shares a single rate limit bucket, and a caller who sends the header picks their own.
- **Sign-in and email routes are also limited per email address.** Someone who knows your address
  can use up its window: 60 seconds for sign-in, an hour for password reset.

## Web app

`src/` is a static single-page app: no server rendering and no Convex client. It calls `/api/auth/*`
and `/api/v1/*` on its own origin with the session cookie, and reads what the server offers from
`/.well-known/kaipu.json` when it starts, so nothing about a server is built into the bundle.

- `convex/http.ts` serves it last, after the auth routes and the JSON 404 for `/api/` and `/ops/`.
- Publish it with `npx @convex-dev/static-hosting upload --build` (development deployment) or
  `npx @convex-dev/static-hosting deploy` (functions and web app, production).
- The page's policy is a `<meta>` tag in `index.html`, because the hosting sets no headers. It
  allows no inline script or style.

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
