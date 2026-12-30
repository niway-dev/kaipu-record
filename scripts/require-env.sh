#!/usr/bin/env bash
# Stop a local command early when the .env it reads has not been generated.
#
#   bash scripts/require-env.sh <file>...
#
# Without this, a missing file is silent: vite, wrangler, electron-vite and
# `bun --env-file` all start happily and fail later on an undefined value.
#
# CI passes through: workflows inject their own environment and never have
# these files.
set -euo pipefail

if [ -n "${CI:-}" ]; then
  exit 0
fi

missing=0
for file in "$@"; do
  if [ ! -f "$file" ]; then
    printf 'error: %s is missing.\n' "${PWD##*/}/$file" >&2
    missing=1
  fi
done

if [ "$missing" -eq 1 ]; then
  cat >&2 <<'MSG'

       This file is gitignored and never committed. Maintainers generate it
       from Infisical and do not edit it. It is usually missing because:

         - this is a fresh clone or a new machine, and the pull never ran;
         - a merge added a new consumer to scripts/env-pull.sh (a new app or
           package), so the pull must run again to create its file;
         - the file was deleted or the repo folder was moved.

       Fix: from the repo root run

         bun env:pull

       It does not write apps/server-hono/.env or packages/infra-db/.env: the
       old API and its database left Infisical when Kaipu Cloud moved to
       Convex. Fill those in by hand if you still run them.

       If that fails with an auth error, run `infisical login` first.
       If it says Infisical did not respond, retry; the pull is all or
       nothing and leaves existing files untouched.

       No Infisical access? Where the app has a committed template, copy it
       instead (from the app directory):

         cp .env.example .env

       apps/kaipu-record, apps/server-hono, apps/web-hono and apps/ops have one;
       packages/infra-db/.env has none. The apps/kaipu-record example
       works as copied; in the others, fill in your own values first.
MSG
  exit 1
fi
