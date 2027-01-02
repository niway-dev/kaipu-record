# apps/ops (`ops.kaipu.app`)

The operator panel: a stateless Cloudflare Worker serving `niway-admin-kit` 1.6.0's `<AdminPanel />`
with the `people` and `features` add-ons behind Cloudflare Access. Invitations, feature state and
grants live in Kaipu Cloud's Convex component `components.adminKit` (`apps/cloud`); ops stores
nothing. The Worker proxies the allowlisted `/api/admin-kit/{people,features}/*` admin routes to
`${KAIPU_API_URL}` with the shared `OPS_API_SECRET`, and `/api/ops/people/plan*` to Convex's
`/ops/v1/people.*` plan routes, which fill the kit's People slots (`web/person-plan.tsx`). See
[ops panel](../../apps/documentation/src/content/docs/features/ops-panel.md).

## Run it locally

From `apps/ops`:

1. `cp .env.example .env` (never `.dev.vars`). The example values are local placeholders only.
2. `bun scripts/dev-access-token.ts owner@example.com`: prints an `ACCESS_JWKS_JSON` line and a JWT
   for that email (which must be in `OPERATOR_EMAILS`). Paste the `ACCESS_JWKS_JSON` line into
   `.env`. The key lives in `.env.dev-access-key` (ignored by git), so the line stays valid.
3. `bun run dev`: it builds the panel's files into `dist/client` first, then starts the Worker on
   `http://localhost:3002` with its inspector on port 9231 (`server-hono` holds 9229, `web-hono`
   9230 and 9233).

Send the JWT as the `Cf-Access-Jwt-Assertion` header on every request, including the page:

- In a browser: a header-modifying extension (ModHeader or similar) for `localhost:3002`, then open
  `http://localhost:3002/`.
- With curl:

  ```sh
  JWT='<the printed token>'
  curl -H "Cf-Access-Jwt-Assertion: $JWT" http://localhost:3002/healthz
  curl -H "Cf-Access-Jwt-Assertion: $JWT" http://localhost:3002/api/ops/session
  curl -H "Cf-Access-Jwt-Assertion: $JWT" http://localhost:3002/api/admin-kit/features/config
  ```

The last call needs the API link. To try both locally: run `npx convex dev` in `apps/cloud`, set the
same `OPS_API_SECRET` there with `npx convex env set`, and put it and
`KAIPU_API_URL=http://127.0.0.1:3211` in this app's `.env`. For the plan and storage in People
also set `PLANS_ENFORCED=true` and `STORAGE_QUOTA_ENFORCED=true` on Convex; without them every
account reports Pro with no cap.

**Never set `ACCESS_JWKS_JSON` in production.** It replaces Access's real signing keys. The Worker
ignores it (and logs one warning) unless `OPS_ORIGIN` is a loopback http origin.

## Tests and checks

```sh
bun run check-types
bun run test          # builds the panel first (wrangler's assets directory), then Vitest on the Workers runtime
npx wrangler deploy --dry-run --outdir "$TMPDIR/ops-dryrun"
```

## Routes

| Route                  | Who          | Guard                                                                                                                                                                                                                                 |
| ---------------------- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /healthz`         | Anyone       | Answers a constant                                                                                                                                                                                                                    |
| `GET /api/ops/session` | The operator | Access JWT whose email is in `OPERATOR_EMAILS`; answers `{ email }`                                                                                                                                                                   |
| `/api/admin-kit/*`     | The operator | Access JWT + `OPERATOR_EMAILS`; writes need a same-origin `Origin`; only the allowlisted `GET`/`POST` `people` and `features` admin routes proxy to `${KAIPU_API_URL}/api/admin-kit/*` with `Authorization: Bearer ${OPS_API_SECRET}` |
| `/api/ops/*`           | The operator | Access JWT + `OPERATOR_EMAILS`; writes need a same-origin `Origin`; calls `POST {KAIPU_API_URL}/ops/v1/*`                                                                                                                             |
| Everything else        | Access user  | Access JWT, then the panel's static files. Signed-in non-operators get the HTML, then `/api/ops/session` returns 403 `{ error: "forbidden", email }` and the page shows the styled refusal with a sign-out link                       |

## The link to the Kaipu API

Ops and the API (`apps/cloud`, on Convex) talk over HTTPS, each proving itself with
`Authorization: Bearer <OPS_API_SECRET>`, the same value on both sides, 32 characters or more.

| Call                                                                                                     | From | To                                                        |
| -------------------------------------------------------------------------------------------------------- | ---- | --------------------------------------------------------- |
| `POST {KAIPU_API_URL}/ops/v1/people.{grantPlan,revokePlan,planHistory}`                                  | Ops  | Plans and their history                                   |
| `GET\|POST {KAIPU_API_URL}/api/admin-kit/{people,features}/*`, the allowlist in `src/admin-kit-proxy.ts` | Ops  | Accounts, invitations, sessions, feature state and grants |

`KAIPU_API_URL` is a var in `wrangler.jsonc`, a bare https origin (no path, query or user; `http` on
localhost only). Without the secret, the panel's calls answer 503 `api_not_linked` and the
upstream `/ops/v1/*` routes do not exist. The proxy sets `redirect: "manual"`, a 5 s timeout
(30 s to delete an account),
forwards only pathname/query/body/`content-type`/`accept`, strips `Cookie`/incoming `Authorization`/`Cf-Access-*` and upstream
`Set-Cookie`, and maps upstream 401/403/redirect/network errors to 502 `{ error: "api_failed" }`,
except the kit's own refusals, which the panel shows.
Admin Kit records shared-token audit entries as `token:ops` (acceptable for a single-operator setup).

## Owner runbook (agents do not run these)

Run from `apps/ops`, logged in to the Cloudflare account that owns `kaipu.app`.

1. Cloudflare Access: create a self-hosted application for host `ops.kaipu.app` only (never
   `*.kaipu.app`), with a policy allowing only the owner's email. Copy its AUD tag. Put
   `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` and `OPERATOR_EMAILS` in the GitHub `production` environment.
2. The link to the API, **before releasing**:
   - Release Kaipu Cloud (`apps/cloud`) first: it registers `components.adminKit`, mounts
     `/api/admin-kit/{people,features}/*` (admin routes only), reads `/api/v1/flags` from the
     component, moves the invitations it still holds into the component, and needs the same `OPS_API_SECRET`.
   - Make one random 32+ character string `OPS_API_SECRET` in Infisical `prod` with tag `cloud`, then
     run `bun env:push prod`: it writes `CLOUD_OPS_API_SECRET` to GitHub, which `release-ops.yml`
     writes to the Worker as `OPS_API_SECRET`. Do not create a GitHub secret by hand.
   - There is no D1 database to create or migrate, and no Access Bypass/rate-limit rule for
     `/internal/flag-decisions` any more.
3. GitHub `production` environment: allow tag `ops-v*` in the deployment policy;
   `CLOUDFLARE_API_TOKEN` needs Workers deploy permission (D1 edit is no longer needed) and
   `CLOUDFLARE_ACCOUNT_ID` is required too. Remove the obsolete ops Better Auth secret.
4. Release ops: merge the release pull request or push an `ops-v*` tag. `release-ops.yml` guards
   `wrangler.jsonc` (`vars.OPS_ORIGIN`, bare-https `vars.KAIPU_API_URL`, `workers_dev: false`,
   `preview_urls: false`, the `ops.kaipu.app` route, no `ACCESS_JWKS_JSON`) and the required secrets
   (`CLOUD_OPS_API_SECRET` 32+ characters), writes the Worker secrets file and deploys with pinned
   wrangler. It applies no migrations.
5. Cleanup after the new Cloud and Ops releases are healthy: delete the old Cloudflare Access
   Bypass policy and rate-limit rule for `ops.kaipu.app/internal/flag-decisions`; remove the old
   ops Better Auth secret from GitHub `production` and `BETTER_AUTH_SECRET` from `kaipu-ops`;
   delete the old D1 database `kaipu-ops` (`c18179b9-a779-4349-a727-60db3aba806c`) and optionally
   drop D1 permission from the deploy token.
6. Verify: `https://ops.kaipu.app` opens the panel; toggling a flag and granting a person work;
   People lists the accounts with their plan; a private window is stopped by Access; the
   Worker refuses requests without the Access JWT; desktop `GET /api/v1/flags` reflects changes.
