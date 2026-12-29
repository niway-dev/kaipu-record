#!/usr/bin/env bash
# Apply apps/ops D1 migrations to production with the pinned wrangler (release-ops.yml only).
#
# Never run this locally against a remote database without the owner's approval; the release
# workflow is its only caller. Uses the same wrangler pin as scripts/deploy-worker.sh.
set -euo pipefail

WRANGLER_VERSION="4.148.0"
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../apps/ops" && pwd)"

# Install first, look up second: `bun pm bin -g` errors on a runner where nothing has been installed yet.
bun add -g "wrangler@$WRANGLER_VERSION" >/dev/null
WRANGLER="$(bun pm bin -g)/wrangler"

installed="$("$WRANGLER" --version 2>/dev/null | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -1 || true)"
if [ "$installed" != "$WRANGLER_VERSION" ]; then
  echo "::error::expected wrangler $WRANGLER_VERSION at $WRANGLER, found '${installed:-none}'" >&2
  exit 1
fi
echo "Using wrangler $installed from $WRANGLER"

cd "$APP_DIR"
"$WRANGLER" d1 migrations apply kaipu-ops --remote
