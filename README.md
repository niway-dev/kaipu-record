# Kaipu — This. Captured.

Screen recordings and screenshots, kept in a folder you own.

Kaipu is a local-first desktop app for recording bugs, explaining changes, annotating
screenshots, and finding those explanations again. Record, trim, annotate, and export
without an account for local use. Cloud capabilities are optional.

## Why Kaipu

**Kaipu = KAY + khiPU → «Esto, registrado».** Our name is a creative brand construction
inspired by “this” and the khipu/quipu, the Andean system of recording information with
cords and knots. It is not a literal Quechua translation. **“This. Captured.”** is our
English brand signature.

**Kai** is the name of our companion, with a small knot that keeps moments as the
preferred visual direction. Final logo, mascot, and notch-state artwork integration
is still pending.

The [canonical brand identity](apps/documentation/src/content/docs/marketing/brand-identity.md)
preserves the adopted meaning, origin story, and sources. Start there for brand work.

## Product and status

- Screen, voice, and camera recording, global shortcuts, and floating recording controls.
- Screenshot capture and annotation, crop, freehand, and redaction tools.
- Lightweight video editing with trim, annotations, auto-zoom, and MP4 export.
- A filesystem-first library that keeps original recordings and exported results.
- macOS is the current product target; a recording-only Windows beta is planned.
- This branch removes mandatory watermarks and adds an opt-in “Made with Kaipu” badge,
  off by default. Packaged-build validation is pending; see the
  [validation checklist](apps/documentation/src/content/docs/backlog/free-tier-no-watermark.md).

Visit [kaipu.app](https://kaipu.app) for available downloads. The source is public under
AGPL-3.0-only. Roadmap items are not claims about the currently downloaded release.

## Start reading

- [Product philosophy](apps/documentation/src/content/docs/desktop/product-philosophy.mdx)
- [Marketing and growth](apps/documentation/src/content/docs/marketing/index.md)
- [Brand and website execution plan](apps/documentation/src/content/docs/plans/2026-09-27-brand-and-website-rollout.md)
- [Product growth roadmap](apps/documentation/src/content/docs/backlog/product-growth.mdx)
- [Commands](apps/documentation/src/content/docs/commands.md)

All maintained project documentation lives in the Astro Starlight site at
`apps/documentation/`. Run `bun run dev` from that directory to read it locally.

## Getting Started

### Prerequisites

- [Bun](https://bun.sh) v1.5.0 or higher

Maintainers also need the [Infisical CLI](https://infisical.com/docs/cli/overview)
and access to the `kaipu-recorder` Infisical project. Contributors do not.

`bun run setup` checks Bun, reports optional tools, and prints how to install Bun or
the Infisical CLI when they are missing. It never installs on your behalf.

### Installation

1. Clone the repository:

```bash
git clone <repository-url>
cd kaipu-record-monorepo
```

2. Install dependencies and check your tooling:

```bash
bun install
bun run setup
```

Then follow the path that matches you.

### Contributor (no Infisical)

`bun run verify` needs no `.env` at all: it runs the workflow checks, lint,
formatting check, package builds, type checks and tests.

The desktop app reads its own `.env`. Copy the committed example; the PostHog keys
are empty, which turns analytics off:

```bash
cp apps/kaipu-record/.env.example apps/kaipu-record/.env
cd apps/kaipu-record
bun run dev
```

If `bun run setup` reports that the native rebuild is pending, run
`bun run rebuild:native` from the repo root before recording. Without it the app
starts, but the global click hook can freeze it.

`apps/web-hono/.env.example` works as copied, in front of a local Kaipu Cloud deployment (see
below). `apps/server-hono` (the old API) also ships one, to fill in with your own database and
secrets. `apps/ops/.env.example` works as copied except
for one generated line: `cd apps/ops && bun scripts/dev-access-token.ts owner@example.com`
prints the `ACCESS_JWKS_JSON` line to paste into `.env`. `apps/ops` needs no
Infisical values. `packages/infra-db/.env` has none: the database scripts and
database-backed suites need your own `DATABASE_URL` there.

For any `.env`-bearing command, a missing file prints both routes: `bun env:pull`
for maintainers, or the copy command where the app has an example file.

### Maintainer

Maintainers have Infisical access and use it as the source of truth, but nothing
talks to it at start-up. One command generates every local `.env` file, and
`bun run dev` and the `db:*` scripts only read those files — so an Infisical outage
blocks a refresh, never your work.

1. Install the Infisical CLI (`bun run setup` prints the command for your OS).
2. Sign in once per machine:

   ```bash
   infisical login
   ```

3. Generate the files, from the repository root:

   ```bash
   bun env:pull
   ```

   It writes `apps/web-hono/.env` and `apps/kaipu-record/.env`, each with only its
   own values and readable only by you. It is all or nothing:
   if Infisical fails part-way, every existing `.env` is left as it was.
   The old API's files, `apps/server-hono/.env` and `packages/infra-db/.env` (the
   `db:*` scripts), are filled in by hand. `apps/ops/.env` is not generated either: copy `apps/ops/.env.example` and follow
   `apps/ops/README.md` (local placeholders and a dev Access token).

4. For the desktop app, follow any native-rebuild instruction from `bun run setup`.
   Native rebuilding is explicit:

   ```bash
   bun run rebuild:native
   ```

5. Start the development servers:

   ```bash
   bun run dev
   ```

   The application will be available at:
   - **Web App**: http://localhost:3001
   - **API Server** (old API): http://localhost:3000

   Sign-in and the account pages on the website come from Kaipu Cloud: follow
   [Behind the website](apps/cloud/README.md#behind-the-website-as-kaipu-cloud-runs).
   `apps/web-hono/.env` must have `KAIPU_API_URL=http://127.0.0.1:3211`, or the website talks to
   the production deployment.

   For backend development, push the database schema:

   ```bash
   bun run db:push
   ```

Run `bun env:pull` again when a value changes in Infisical, when a new variable
is added, or when an app reports a missing variable at start-up — a missing file
or variable says so and points back to this command. Do not hand-edit the files:
the next pull overwrites them.

To point one command somewhere else, set the variable inline; it wins over the
file: `DATABASE_URL='<url>' bun run plan show <email>`.

### Environment variables

Every variable, which Infisical folder holds it, and which apps read it:
**[Secrets layout — folders and tags](apps/documentation/src/content/docs/deployment/secrets-layout.md)**.

The short version: **folders group by what a leak would allow** (`/public`,
`/auth`, `/deploy`, `/signing`), and **tags name the consumer** (`web-hono`,
`kaipu-record`, `cloud`, `ci-deploy`). Scripts filter by tag, so each app
receives only its own values — the desktop build never sees a server credential.

Adding a variable means creating it in Infisical with a folder and at least one
tag. **An untagged secret is silently absent** from every filtered fetch rather
than an error, so tag it as you create it.

## Project Structure

```
kaipu-record-monorepo/
├── apps/
│   ├── kaipu-record/     # Electron desktop recorder and editors
│   ├── web-hono/         # Website and web app (TanStack Start)
│   ├── server-hono/      # Hono API on Cloudflare Workers
│   ├── ops/              # Operator panel (admin-kit feature flags)
│   └── documentation/    # Astro Starlight documentation
│
├── packages/
│   ├── domain/           # Pure business logic: schemas, types, repository interfaces
│   ├── application/      # Use cases (depends only on domain interfaces)
│   ├── infra-db/         # Infrastructure: Drizzle schemas, repositories, mappers
│   ├── infra-auth/       # Infrastructure: Better Auth configuration
│   ├── web-ui/           # Shared React UI components (shadcn/ui)
│   ├── i18n/             # Shared English/Spanish messages
│   ├── tokens/           # Shared light/dark design tokens
│   └── config/           # Shared TypeScript configuration
```

## Available Scripts

The full reference — every command, per-app scripts, and how to make an account premium
(`bun run plan grant <email>`) in development or production — lives in the docs site:
[Commands](apps/documentation/src/content/docs/commands.md).

### Development

- `bun run dev` -- Start all applications in development mode
- `bun run dev:web-hono` -- Start only the web application
- `bun run dev:server-hono` -- Start only the API

### Building

- `bun run build` -- Build all applications for production

### Database

- `bun run db:push` -- Apply the schema to the database (how schema changes ship)
- `bun run db:studio` -- Open Drizzle Studio (database GUI)

### Plans (premium)

- `bun run plan show|grant|revoke <email>` -- Inspect, grant or revoke account entitlements; what each plan includes is documented on the docs site's Plans page (`features/plans`)

### Code Quality

- `bun run check-types` -- Check TypeScript types across all packages
- `bun run verify` -- Run workflow checks, lint, format checks, package builds, types, and tests
- `bun run lint` -- Lint all files with `bun lint`
- `bun run format` -- Format all files with `bun fmt`
- `bun run format:tracked` -- Format only git-tracked files
- `bun run check` -- Run both lint and format

## Architecture

The shared backend packages follow DDD + Hexagonal Architecture with a layer-first structure. Inner layers never depend on outer layers. Desktop-specific architecture is documented separately in the docs site.

```
                ┌─────────────────┐
                │     domain      │  Pure. No dependencies.
                │  schemas, types │  Schemas, types, repository interfaces.
                │  repo interfaces│
                └────────┬────────┘
                         │
             ┌───────────┼───────────┐
             v                       v
      ┌──────────────┐       ┌──────────────┐
      │  application │       │   infra-db   │
      │  (use cases) │       │   infra-auth │
      │              │       │              │
      │  imports     │       │  implements  │
      │  from domain │       │  domain      │
      └──────┬───────┘       └──────┬───────┘
             │                      │
             └──────────┬───────────┘
                        v
                 ┌─────────────┐
                 │    apps     │  Wire everything together.
                 │ server, web │  Dependency injection happens here.
                 │   desktop   │
                 └─────────────┘
```

See the [desktop recording pipeline](apps/documentation/src/content/docs/desktop/recording-pipeline.md)
and [architecture docs](apps/documentation/src/content/docs/architecture/) for the current implementation.

## Tech Stack

| Layer         | Technology                             |
| ------------- | -------------------------------------- |
| Runtime       | Bun                                    |
| Language      | TypeScript                             |
| Monorepo      | Turborepo + Bun Workspaces             |
| Frontend      | TanStack Start, React, TanStack Router |
| Backend       | Hono, oRPC                             |
| Desktop       | Electron, React, WebCodecs, Mediabunny |
| Database      | Neon PostgreSQL, Drizzle ORM           |
| Auth          | Better Auth                            |
| UI Components | shadcn/ui, Tailwind CSS                |
| Linting       | bun lint                               |
| Formatting    | bun fmt                                |
| Deployment    | Cloudflare Workers                     |
| Documentation | Astro Starlight                        |

## Deployment

The web app and ops panel deploy to Cloudflare Workers, and Kaipu Cloud to Convex. Deploys are
driven by release-please: merging its release PR tags a component (`web-v*`, `ops-v*`,
`cloud-v*`, `desktop-v*`) and the matching workflow ships it. The old API server is no longer
released.

For manual deployment commands and prerequisites, use the
[deployment documentation](apps/documentation/src/content/docs/deployment/).

**Worker secrets are not set with `wrangler secret put`.** Production still
reads them from GitHub Secrets inside the release workflows; migrating that to
Infisical with OIDC is pending. Setting a secret by hand creates a value no
workflow knows about and that nothing will keep in sync.

To run your own server instead, on Convex and R2, follow
[self-hosting a Kaipu server](apps/documentation/src/content/docs/features/self-hosting.md).

## Maintainer and contributing

Kaipu Record is written and maintained by **Cristian Sotomayor
([@csdev19](https://github.com/csdev19))** and published by **Niway S.A.C.**

Pull requests from outside contributors are welcome. Start with a
[good first issue](https://github.com/niway-dev/kaipu-record/issues?q=is%3Aissue%20is%3Aopen%20label%3A%22good%20first%20issue%22)
or [help wanted](https://github.com/niway-dev/kaipu-record/issues?q=is%3Aissue%20is%3Aopen%20label%3A%22help%20wanted%22)
issue and follow [CONTRIBUTING.md](CONTRIBUTING.md). Report bugs and request features through
[issues](https://github.com/niway-dev/kaipu-record/issues), and report a vulnerability
privately as [SECURITY.md](SECURITY.md) explains.

## License

Kaipu Record — Copyright (C) 2025-2026 Cristian Sotomayor, published by Niway S.A.C.

This program is free software: you can redistribute it and/or modify it under the terms of
the GNU Affero General Public License as published by the Free Software Foundation,
**version 3 only** (`AGPL-3.0-only`) — not any later version. It is distributed WITHOUT ANY
WARRANTY. The full text is in [LICENSE](LICENSE), unmodified.

- **Use is free, commercial use included.** The license puts no limit on who uses Kaipu or why.
- **The name and logo are not licensed.** A fork ships under its own name; see
  [TRADEMARKS.md](TRADEMARKS.md).
- **Contributions** are accepted under the [Contributor License Agreement](CLA.md).

The [open-source plan](apps/documentation/src/content/docs/marketing/open-source.md)
records why the repository is open and how contributions are handled.
