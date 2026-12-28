#!/usr/bin/env bash
# Deploy one Cloudflare Worker with the pinned wrangler and its secrets file.
#
#   bash scripts/deploy-worker.sh <app-dir> [--dry-run] [--outdir <dir>]
#
# The release workflows and the release-candidate PR check run this same script, so a
# deploy command that cannot run fails on the pull request instead of on the tag.
#
# `--outdir <dir>` (or WORKER_DRY_RUN_OUTDIR) keeps the dry-run bundle for bundle-size
# metrics (deployment/pr-checks.md). Real deploys reject `--outdir`.
#
# Why not cloudflare/wrangler-action: it resolves wrangler with `npx` inside the app
# directory, so an app with its own wrangler devDependency (server-hono pins 4.63.0)
# silently shadows the version the workflow installed. That is how api-v0.5.0 failed
# with "Unknown arguments: secrets-file" while release-web, whose app has no local
# wrangler, kept working.
#
# Expects <app-dir>/worker-secrets.json (written by the workflow). With --dry-run it
# bundles and validates every argument without credentials and without deploying.
set -euo pipefail

# One place for the version. `deploy --secrets-file` needs it; the workspace's 4.63.0
# does not have the flag.
WRANGLER_VERSION="4.148.0"

APP_DIR="${1:?usage: deploy-worker.sh <app-dir> [--dry-run] [--outdir <dir>]}"
shift

dry_run=false
outdir="${WORKER_DRY_RUN_OUTDIR:-}"
outdir_from_flag=false
while [ "$#" -gt 0 ]; do
  case "$1" in
    --dry-run)
      dry_run=true
      ;;
    --outdir)
      [ "$#" -ge 2 ] || {
        echo "::error::--outdir requires a directory" >&2
        exit 1
      }
      outdir="$2"
      outdir_from_flag=true
      shift
      ;;
    --outdir=*)
      outdir="${1#--outdir=}"
      outdir_from_flag=true
      ;;
    *)
      echo "::error::unknown argument: $1" >&2
      exit 1
      ;;
  esac
  shift
done

if [ "$dry_run" != true ] && { [ -n "$outdir" ] || [ "$outdir_from_flag" = true ]; }; then
  echo "::error::--outdir / WORKER_DRY_RUN_OUTDIR is only valid with --dry-run" >&2
  exit 1
fi
if [ "$dry_run" = true ] && [ "$outdir_from_flag" = true ] && [ -z "$outdir" ]; then
  echo "::error::--outdir requires a directory" >&2
  exit 1
fi

# Install first, look up second: `bun pm bin -g` errors on a runner where nothing has
# been installed globally yet. Re-adding the same exact version is a no-op.
bun add -g "wrangler@$WRANGLER_VERSION" >/dev/null
WRANGLER="$(bun pm bin -g)/wrangler"

installed="$("$WRANGLER" --version 2>/dev/null | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -1 || true)"
if [ "$installed" != "$WRANGLER_VERSION" ]; then
  echo "::error::expected wrangler $WRANGLER_VERSION at $WRANGLER, found '${installed:-none}'" >&2
  exit 1
fi
echo "Using wrangler $installed from $WRANGLER"

APP_DIR="$(cd "$APP_DIR" && pwd)"
if [ ! -f "$APP_DIR/worker-secrets.json" ]; then
  echo "::error::$APP_DIR/worker-secrets.json is missing" >&2
  exit 1
fi

extra=()
if [ "$dry_run" = true ]; then
  if [ -z "$outdir" ]; then
    outdir="$(mktemp -d)"
  else
    mkdir -p "$outdir"
    outdir="$(cd "$outdir" && pwd)"
  fi
  extra=(--dry-run --outdir "$outdir")
fi

# Absolute path, never a bare `wrangler`: the app's node_modules/.bin must not win.
"$WRANGLER" deploy --cwd "$APP_DIR" --secrets-file "$APP_DIR/worker-secrets.json" ${extra[@]+"${extra[@]}"}
