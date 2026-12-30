---
title: Open source under AGPL-3.0
description: Why Kaipu is open source under AGPL-3.0-only, why the whole monorepo is open, how the CLA keeps one owner, why the name is not licensed, and how contributions are kept from breaking the product.
---

# Open source under AGPL-3.0

**Owner decision · 2026-09-27.** Kaipu Record is open source under the
**GNU Affero General Public License v3, version 3 only** (`AGPL-3.0-only`). The repository has
been public since 2026-10-05.

Where the license is stated (2026-10-30, NIW2-566):

- `LICENSE` holds the unmodified AGPL-3.0 text, so GitHub and license scanners detect it.
  It used to carry a header saying "or any later version", which contradicted
  `AGPL-3.0-only`; the copyright and version-3-only notice now live in the README.
- The root `package.json` and `packages/application`, `packages/domain` and
  `packages/web-ui` declare `"license": "AGPL-3.0-only"`. The other workspace packages are
  private and declare nothing; the root `LICENSE` covers them.

## Why open source is an asset here

- **Trust.** A screen recorder asks for screen capture, accessibility and system audio. "Read
  the code" is the strongest answer to "what does this do with my screen?" That matters more
  in this category than in most.
- **Distribution.** The two closest competitors are open source. Cap's stars and Recordly's
  "free alternative to Screen Studio" story are their acquisition channel. A closed app
  competes for the same users without that channel.
- **It does not conflict with the model.** The [monetization ADR](/desktop/filesystem-first-monetization/)
  already commits to "local is free, the network layer is what is sold." Cap runs exactly that
  model on AGPL. Opening the source changes nothing about what is charged for.

## Why AGPL and not MIT

The repository was MIT. MIT lets anyone repackage the app and sell it, or run the cloud
server as their own service, with no obligation to publish changes. AGPL requires anyone who
distributes a modified app **or runs a modified server for users over a network** to publish
their changes. That protects the cloud layer, which is the business, while leaving every user
free to read, build and modify the app. Cap and Recordly both chose AGPL for the same reason.

**Relicensing is clean.** Every commit in the history is by the owner; there are no outside
contributors whose consent would be needed. Nobody outside received the code under MIT, so
there is no earlier MIT copy in circulation.

## Keeping one owner: the CLA

The owner wants outside contributions **and** full ownership of the project. Under plain AGPL
those conflict: each contributor would keep the copyright to their part, and any later license
change — including the source-available fallback below — would need every one of them to
agree. Cap has this problem: it restricts commercial use of its official builds while
accepting outside contributions without a contributor agreement.

So every contributor signs the [Contributor License Agreement](https://github.com/niway-dev/kaipu-record/blob/main/CLA.md)
on their first pull request (decided 2026-10-30, NIW2-566). The contributor keeps their
copyright and grants Niway S.A.C. a broad license, including the right to relicense; versions
already published under the AGPL stay under the AGPL. Until a lawyer reviews it, the text is a
project draft. Signing is a comment on the pull request; there is no CLA bot, and the maintainer
checks for the comment on the first pull request before merging.

## The name is not licensed

The AGPL covers the code, not the brand. [TRADEMARKS.md](https://github.com/niway-dev/kaipu-record/blob/main/TRADEMARKS.md)
says a distributed fork uses its own name and icon. That is the cheapest protection against
the reopen condition below, a fork shipped as a competing product.

## The monorepo opens as a whole

The monorepo means there is no "open the desktop app, keep the server private." Splitting
`apps/server-hono`, `packages/infra-*` and the Cloudflare workers into a second repository
would cost more than it protects, and would break the single-source-of-truth docs site. So
the decision was: **everything opens**, as Cap does, with a security pass on the server as the
price. That pass is the [backend security hardening](/backlog/backend-security-hardening/)
workstream; with the server code public, it is a hard requirement rather than a nice-to-have.

## Open-time checklist

This was written as the list to finish before going public. The repository went public on
2026-10-05 with items 5–7 done. The others have no recorded outcome on this page, and item 3
is still open (the [filesystem-first monetization ADR](/desktop/filesystem-first-monetization/)
is in Spanish). Treat every item without a date as open until someone records it. Each item
is a way a public repository has hurt a project like this one.

1. **Secrets.** Scan the _entire git history_, not just `HEAD`, for tokens, keys, database
   URLs and Infisical exports. Rotate anything found, then rewrite or squash history if
   needed. Infisical already keeps secrets out of files; the scan is for the past.
2. **Security hardening.** The seven "blocks cloud production" backlog items
   ([backend](/backlog/backend-security-hardening/), [dependencies](/backlog/dependency-security-upgrades/),
   [R2 integrity](/backlog/r2-upload-integrity/), [cloud config](/backlog/production-cloud-security/),
   [abuse controls](/backlog/api-abuse-controls/), [Electron](/backlog/electron-security-hardening/),
   [data lifecycle](/backlog/cloud-data-lifecycle/)) are done or explicitly accepted.
3. **Docs language.** The remaining Spanish pages are translated or moved out of the public
   site; the repo content rule is English.
4. **Personal references.** Nothing in docs, fixtures or comments that names people, clients
   or private infrastructure that should not be public.
5. **`CONTRIBUTING.md`** with the contribution policy below. _Done 2026-10-05; policy rewritten
   2026-12-28._
6. **`SECURITY.md`** with a private disclosure address. _Done 2026-10-05: GitHub private
   vulnerability reporting, with `contacto@niway.dev` as the fallback._
7. **Issue templates** that ask for the app version, OS and a recording of the problem.
   _Done 2026-10-05._
8. **A first public release** with signed macOS and Windows artifacts already attached, so the
   first visitor can download, not only clone.

## Contribution policy

Recordly's public post-mortem is the warning: unreviewed, AI-generated pull requests introduced
export crashes, memory leaks and audio desync, and with one maintainer offline there was no one
to catch them. Kaipu is also a one-person project. The rules exist so that stays survivable.

**Owner decision · 2026-12-28.** Pull requests from outside contributors are welcome, opened
from a fork of this repository. This replaces the 2026-10-05 rule that limited pull requests to
collaborators: nobody should have to be added by hand to send a small fix.

- **Pull requests from forks are welcome.** GitHub requires the maintainer's approval before a
  fork's workflow runs, so nothing runs unread. A fork pull request gets every Linux check after
  a security gate on the changed files, and never the macOS end-to-end suite, an environment, a
  secret or the advisory agent review ([PR checks](/deployment/pr-checks/)). Setup needs no
  Infisical access, so a newcomer can install, test and verify without a secret.
- **Honest limit.** A fork pull request can edit the workflow that judges it, because GitHub
  runs the workflow from the pull request's merge commit. The security gate checks content, not
  the workflow's own integrity. What protects the repository is owner approval before any run,
  no secrets, a read-only token and the owner reading the diff; green checks on a PR touching
  `.github/` prove nothing on their own.
- **Why this changed.** The 2026-10-05 decision closed outside pull requests because unreviewed
  AI-generated PRs had hurt a comparable project (Recordly) and a one-person project could not
  absorb the review load. It can safely reopen now: setup needs no Infisical, and fork pull
  requests pass a security gate and the Linux checks while seeing no secret. The owner wants
  outside contributions — the CLA exists to accept them — and a clear way in for small issues
  serves that better than a closed door.
- **Rejected.** Keeping pull requests restricted to collaborators (and auto-closing outside
  pull requests, as tldraw does) turns away the contributions we want. Using `pull_request_target`
  or `workflow_run` to check forks would run fork code with repository credentials.
- **Issue before pull request, for everyone.** A pull request links the issue it resolves;
  larger features need agreement on an issue before any code.
- **Small, single-purpose PRs.** One behavior per PR; refactors travel separately.
- **The existing gates still apply.** The pre-push hook (lint, format, builds, types) on every
  change, and in Actions the release pull request's `verify`, app builds and macOS end-to-end
  suite, plus the Linux checks for fork pull requests
  ([PR checks](/deployment/pr-checks/)).
- **Disclose generated code.** A PR must say whether it was produced with an AI tool and
  confirm the author ran it. Undisclosed generated PRs are closed.
- **A person behind every pull request (owner decision · 2026-12-29).** AI help is fine; a PR
  that appears to come from an autonomous agent or a bulk-submission account, or that is
  low-effort generated code, is closed without a detailed review, even when disclosed and green.
  The aim is contributors who use Kaipu and can answer for their change, and review time is the
  scarce resource. The maintainer judges by signals (many PRs across unrelated repositories in
  days, no answer to a question), which are not proof, so a closed author can ask for another
  look. _Rejected:_ banning AI tools, which cannot be checked and turns away people who use them
  well; accepting any PR that passes. _Reopen when:_ real people are closed by mistake more than
  once, or agent PRs stop arriving.
- **No drive-by dependency changes.** Adding or upgrading a dependency needs its own issue,
  because there is no `postinstall` and native rebuilds are explicit by design.
- **Maintainer bandwidth is the limit.** Response time is best-effort; the roadmap is the
  owner's. Forks are welcome, that is what the license is for.
- **What would close it again.** A volume of low-quality pull requests that costs more review
  time than it saves returns the repository to its collaborator-only pull request setting
  ([GitHub, Feb 2026](https://github.blog/changelog/2026-02-13-new-repository-settings-for-configuring-pull-request-access/))
  until the load is manageable. A fork shipped as a competing product keeps the source-available
  fallback below.

## Timing

The plan was to open the repository as part of the launch bundle: Windows beta, no-watermark
free tier, the new landing, the benchmarks page and the AGPL repository in one announcement.
The repository went public earlier, on 2026-10-05, together with `CONTRIBUTING.md`,
`SECURITY.md` and the issue templates; the announcement can still bundle the rest.

## Alternatives kept in reserve

- **Source-available (Fair Source / BSL).** Readable code without redistribution rights. Less
  community pull, more control. The fallback if AGPL turns out to invite a fork-as-product
  anyway.
- **Split repositories.** Only if the server grows a life of its own; today the cost outweighs
  the benefit.

## Reopens when

A fork ships as a competing product, or maintenance load from contributions exceeds what one
person can review. The first prompts the source-available fallback; the second returns the
repository to its collaborator-only pull request setting
([Contribution policy](#contribution-policy)).
