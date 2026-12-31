# apps/ops (`ops.kaipu.app`)

The operator panel: `niway-admin-kit` 1.2.0's `AdminPanel` with only the `features` add-on, on its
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

| Route                              | Who          | Guard                                                                                                                                |
| ---------------------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /healthz`                     | Anyone       | Answers a constant                                                                                                                   |
| `POST /api/auth/cf-access/session` | The operator | Access JWT whose email is in `OPERATOR_EMAILS`                                                                                       |
| `/api/auth/*`                      | The panel    | Access JWT, then Better Auth; admin routes also require the kit's `all` check (operator session whose email is the JWT's email)      |
| `GET /internal/flag-decisions`     | The API      | `OPS_API_SECRET` as a bearer token, in place of the Access JWT                                                                       |
| `/api/ops/*`                       | The panel    | Access JWT, then a Better Auth session of an `OPERATOR_EMAILS` address equal to the JWT's email; writes also need an Origin we serve |
| Everything else                    | The operator | Access JWT, then the panel's static files                                                                                            |

## The link to the Kaipu API

Ops and the API (`apps/cloud`, on Convex) call each other over HTTPS, each proving itself with
`Authorization: Bearer <OPS_API_SECRET>`, the same value on both sides, 32 characters or more.

| Call                                                                                                                    | From | To                              |
| ----------------------------------------------------------------------------------------------------------------------- | ---- | ------------------------------- |
| `POST {KAIPU_API_URL}/ops/v1/users.{findByEmail,findByIds,search}`                                                      | Ops  | The people a flag is for        |
| `POST {KAIPU_API_URL}/ops/v1/invites.{list,add,cancel}`, `people.{list,block,unblock,grantPlan,revokePlan,planHistory}` | Ops  | Invitations, accounts and plans |
| `GET {OPS_URL}/internal/flag-decisions?userId=…`                                                                        | API  | The saved switches              |

`KAIPU_API_URL` is a var in `wrangler.jsonc`; `OPS_URL` is set on the API. Both are bare https
origins (no path, query or user; `http` on localhost only). Without the secret, ops names nobody,
offers no picker and the People section says the API is not linked; none of those `/ops/v1` routes
exists.

To try both locally: run `npx convex dev` in `apps/cloud`, set `OPS_API_SECRET`,
`OPS_URL=http://localhost:3002`, `PLANS_ENFORCED=true` and `STORAGE_QUOTA_ENFORCED=true` there
with `npx convex env set`, and put the same secret and `KAIPU_API_URL=http://127.0.0.1:3211` in
this app's `.env`. Without the two enforcement variables every account reports Pro with no cap,
so the plan and storage columns prove nothing.

To see an ended Pro row locally, give Pro through the panel and then set its `currentPeriodEnd`
in the local Convex dashboard, or import a `subscriptions` row with `npx convex import`. There is
no function for an ended row; do not add one.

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
4. The link to the API, **before releasing a version that has it**:
   - Do not release it before Kaipu Cloud (`apps/cloud`) serves production. It no longer has service
     bindings, so until then ops could not name anyone.
   - Make one random 32+ character string. Add it as `OPS_API_SECRET` and `OPS_URL=https://ops.kaipu.app`
     to Infisical `prod` with the tag `cloud`, then run `bun env:push prod`: it writes
     `CLOUD_OPS_API_SECRET` to the GitHub `production` environment, which `release-ops.yml` reads
     as the Worker's `OPS_API_SECRET`, and the cloud release sends the same value to Convex. Do not
     create a GitHub secret by hand; a value set on Convex by hand is removed by that release.
   - In Cloudflare Access, add a Bypass policy for the single path
     `ops.kaipu.app/internal/flag-decisions`. Nothing else under `/internal` may skip Access.
   - `OPS_API_SECRET` must differ from `OPS_BETTER_AUTH_SECRET`; the release refuses otherwise.
   - Recommended: a Cloudflare rate-limiting rule on `/internal/flag-decisions`. Every flag read by
     every user arrives there from Convex's addresses, so set it well above that traffic (a tripped
     rule reads as flags unavailable), or count only 401 answers if your plan can.
   - The failure limiter on the Convex side (`/ops/v1/*`) signals a flood but does not stop guesses,
     because the right secret is always let through. The secret's length is what stops them.
5. Release ops: merge the release pull request or push an `ops-v*` tag. `release-ops.yml` writes
   the five Worker secrets and applies `migrations/` to the remote D1 before deploying.
6. Verify: `https://ops.kaipu.app` opens the panel with both flags; a private window is stopped by
   Access; the Worker refuses a request without the Access JWT header; `/internal/flag-decisions`
   answers 401 without the secret and the decisions with it.
