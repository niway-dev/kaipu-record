# apps/ops (`ops.kaipu.app`)

The operator panel: `niway-admin-kit` 1.1.1's `AdminPanel` with only the `features` add-on, on its
own Cloudflare Worker (`kaipu-ops`) and its own D1 database (`kaipu-ops`). A session only comes from
Cloudflare Access: the page signs in by itself through `POST /api/auth/cf-access/session`, which
verifies the Access JWT and requires its email in `OPERATOR_EMAILS`. See
[ops panel](../../apps/documentation/src/content/docs/features/ops-panel.md).

## Run it locally

From `apps/ops`:

1. `cp .env.example .env` (never `.dev.vars`). The example values are local placeholders only.
2. `bun scripts/dev-access-token.ts owner@example.com`: prints an `ACCESS_JWKS_JSON` line and a JWT
   for that email (which must be in `OPERATOR_EMAILS`). Paste the `ACCESS_JWKS_JSON` line into
   `.env`. The key lives in `.env.dev-access-key` (ignored by git), so the line stays valid.
3. `bun run db:migrate:local`: applies `migrations/` to the local D1.
4. `bun run dev`: it builds the panel's files into `dist/client` first, then starts the Worker on
   `http://localhost:3002` with its inspector on port 9231 (`server-hono` holds 9229, `web-hono`
   9230 and 9233).

Send the JWT as the `Cf-Access-Jwt-Assertion` header on every request, including the page:

- In a browser: a header-modifying extension (ModHeader or similar) for `localhost:3002`, then open
  `http://localhost:3002/`.
- With curl:

  ```sh
  JWT='<the printed token>'
  curl -H "Cf-Access-Jwt-Assertion: $JWT" http://localhost:3002/healthz
  curl -c jar -X POST -H "Cf-Access-Jwt-Assertion: $JWT" -H 'Origin: http://localhost:3002' \
    -H 'Content-Type: application/json' -d '{}' \
    http://localhost:3002/api/auth/cf-access/session
  curl -b jar -H "Cf-Access-Jwt-Assertion: $JWT" http://localhost:3002/api/auth/features/config
  ```

**Never set `ACCESS_JWKS_JSON` in production.** It replaces Access's real signing keys. The Worker
ignores it (and logs one warning) unless `BETTER_AUTH_URL` is a loopback http origin.

## Tests and checks

```sh
bun run check-types
bun run test          # builds the panel first (wrangler's assets directory), then Vitest on the Workers runtime with a local D1
bun run gen:auth-sql  # prints the full schema; after a model change, diff it by hand into a new numbered migration
npx wrangler deploy --dry-run --outdir "$TMPDIR/ops-dryrun"
```

## Routes

| Route                              | Who          | Guard                                                                                                                           |
| ---------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| `GET /healthz`                     | Anyone       | Answers a constant                                                                                                              |
| `POST /api/auth/cf-access/session` | The operator | Access JWT whose email is in `OPERATOR_EMAILS`                                                                                  |
| `/api/auth/*`                      | The panel    | Access JWT, then Better Auth; admin routes also require the kit's `all` check (operator session whose email is the JWT's email) |
| Everything else                    | The operator | Access JWT, then the panel's static files                                                                                       |

The API Worker also reads the saved switches through a service binding to the `FlagDecisions`
entrypoint (`src/flag-decisions.ts`), which answers no HTTP request. "Manage people" goes the other
way: this Worker finds Kaipu accounts through the API's `UserDirectory` entrypoint. To try both
locally, run this Worker and `apps/server-hono` at the same time.

## Owner runbook (agents do not run these)

Run from `apps/ops`, logged in to the Cloudflare account that owns `kaipu.app`.

1. Cloudflare Access: create a self-hosted application for host `ops.kaipu.app` only (never
   `*.kaipu.app`), with a policy allowing only the owner's email. Copy its AUD tag.
2. D1: `kaipu-ops` exists and its `database_id` is in `wrangler.jsonc`. To move to another account,
   run `npx wrangler d1 create kaipu-ops` and replace the id.
3. GitHub `production` environment: allow tag `ops-v*` in the deployment policy; `CLOUDFLARE_API_TOKEN`
   needs Workers deploy and D1 edit permissions, and `CLOUDFLARE_ACCOUNT_ID` is required too. Add
   `OPS_BETTER_AUTH_SECRET` (a random 32+ character string; never the API's `BETTER_AUTH_SECRET`),
   `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` and `OPERATOR_EMAILS`.
4. Release ops: merge the release pull request or push an `ops-v*` tag. `release-ops.yml` writes
   the four Worker secrets and applies `migrations/` to the remote D1 before deploying. A release
   that uses a new API entrypoint goes after the API's.
5. Verify: `https://ops.kaipu.app` opens the panel with both flags; a private window is stopped by
   Access; the Worker refuses a request without the Access JWT header.
