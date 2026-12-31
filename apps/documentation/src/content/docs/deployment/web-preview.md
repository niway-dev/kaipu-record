---
title: Web preview deploys
description: How to look at the web app on the real Cloudflare edge before a release, through an uploaded Worker Version URL that routes no production traffic.
lastVerified: 2026-12-31
paths:
  - .github/workflows/preview-web.yml
  - apps/web-hono/wrangler.jsonc
  - packages/infra-cloudflare/src/proxy-handler.ts
  - scripts/deploy-worker.sh
  - apps/cloud/convex/auth.ts
---

## What it does

The `Preview Web` workflow uploads what is on a branch as a Cloudflare Worker version and prints its
Version URL. The version is uploaded, never deployed, so visitors keep getting whatever the last
release deployed. It is the "look at it on real infrastructure before I tag it" step: real edge,
real brotli and real time to first byte, which a local `vite preview` (no compression) cannot show.
It is a looking glass, not a gate: nothing forces a run before a tag.

## How it works

1. Run the workflow by hand (`workflow_dispatch`) with two optional inputs: `ref` (branch or SHA,
   default `main`) and `message` (the label shown beside the version in the Cloudflare dashboard).
2. The job runs in the `preview` GitHub environment, not `production`, so the run page never
   announces a production deploy that is not happening. Runs are serialized in the `preview-web`
   concurrency group without cancelling, and they do not block Release Web.
3. It builds the packages and the app the same way the release job does, then runs
   `wrangler versions upload`. The workflow never runs `deploy`; that stays in the release workflow
   (see [Release pipeline](/deployment/release-pipeline/) and [CI/CD pipelines](/deployment/ci-cd-pipelines/)).
4. Wrangler is pinned to the same version as `scripts/wrangler-pinned.sh` (4.148.0), so the preview is
   uploaded with the tool the release deploys with. Keep the two equal.
5. The step summary prints the ref, commit, version id and Version URL, plus the Lighthouse commands
   (desktop and mobile) to measure it. With no URL it explains that the preview-URL flag is off in
   Cloudflare; the upload itself is intact.
6. `apps/web-hono/wrangler.jsonc` sets `preview_urls: true` and leaves `workers_dev` off, so each
   version gets its own address while the deployed Worker gets no second public origin.

## Contracts

- **A Version URL inherits the Worker's real secrets and variables**, `WEB_PROXY_SECRET` among
  them, so it reaches the production Convex deployment and its data. It is the last look before a
  tag, not a sandbox. `KAIPU_API_URL` is a plain variable in `wrangler.jsonc` (it is not a secret);
  a local `.env` overrides it.
- **On a `*.workers.dev` host the Worker's proxy only reads:** it sends neither proxy header and
  answers 403 to every method but `GET` and `HEAD` on the proxied paths, so Kaipu Cloud counts a
  preview's requests as the Worker's. This is the uploaded code's own check: a ref from before it
  has none.
- **Cloudflare Access must protect the Worker's preview URLs** (Worker → Access → Previews only, so it
  follows the Worker and not a hostname). It goes off only for a PageSpeed window, which would
  otherwise score the login page; local Lighthouse should send an Access service token (not built).
  This is dashboard state: check it with `curl -sI <version URL>`, which must redirect to the Access
  login. A `200` means every version is public.
- **Cloudflare stamps `x-robots-tag: noindex`** on Version URLs, so SEO scores there are not
  representative and previews cannot create duplicate-content problems.

## Decisions

- **Use a Version URL for the pre-release look:** it is real edge and brotli, which a local `vite
  preview` lacks, and it routes no production traffic. _Rejected:_ per-branch `wrangler preview`
  (the question is the release candidate, not branch testing); a twin preview Worker
  (`preview_urls` is independent of `workers_dev`, so the twin's only gain was isolation that Access
  plus the no-write rule already give); measuring production after release (the look must precede
  the tag).
- **(Not built) No persistent development environment:** when one is needed it is a separate Worker
  with its own name and bindings, and `KAIPU_API_URL` must name a deployment of its own. _Reopen
  when:_ a pre-production need writes (signup, data edits, API exercise).

## Gotchas

- **Sign-in and writes are refused on a Version URL**, by the Worker, whatever `Origin` the caller
  claims.
- **Versions expire.** Cloudflare keeps 100 versions and 1000 aliases, so a measurement records the
  commit, never just the URL. The web vitals baseline records mobile Lighthouse 57 locally at
  `78f6dea` and 71 on the edge at `976105a`; those are different commits, so the two scores are not
  a like-for-like comparison. See [Web vitals baseline](/frontend/web-vitals-baseline/).
- **Version URLs have no logs.** Debug elsewhere.
- **A `GET` still reaches production:** a link that acts on a token, such as an email
  verification, does its work there too.
