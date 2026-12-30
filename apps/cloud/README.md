# @kaipu/cloud

The Kaipu server as one [Convex](https://www.convex.dev) deployment: database and Better Auth.
Storage, `/api/v1` and the web app are not here yet; `apps/server-hono` still serves production.

## Run it locally

```bash
cd apps/cloud
npx convex dev
```

The first run asks you to log in to Convex or to run a local deployment. To skip the account
altogether, prefix the command with `CONVEX_AGENT_MODE=anonymous`. The CLI writes `.env.local`
(ignored by git) with the deployment's URLs; `CONVEX_SITE_URL` is the one that serves `/api/auth/*`.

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

## Develop

```bash
bun run --filter @kaipu/cloud check-types
bun run --filter @kaipu/cloud test     # convex-test: no deployment needed
bun run --filter @kaipu/cloud codegen  # after adding or renaming a module; commit convex/_generated
```

`bun run dev` at the root does not start this app. Use `bun run dev:convex` here.

Rules of the code:

- `convex/lib/env.ts` is the only file that reads `process.env`.
- No function is public except the auth routes; the rest are `internal*`.
- Server-side calls to `auth.api.getSession` with the caller's headers go through
  `withoutUnsignedBearer` (`convex/lib/bearer.ts`): the Convex plugin accepts a bare session id as
  a bearer token.
- Module names are camelCase: Convex refuses a hyphen in a path.
