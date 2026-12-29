#!/usr/bin/env bash
set -euo pipefail

if [ -z "${CI:-}" ]; then
  echo "error: migrate-ops-d1.sh only runs in CI; refusing to migrate production locally." >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=scripts/wrangler-pinned.sh
source "$SCRIPT_DIR/wrangler-pinned.sh"

install_pinned_wrangler

APP_DIR="$(cd "$SCRIPT_DIR/../apps/ops" && pwd)"
cd "$APP_DIR"
"$WRANGLER" d1 migrations apply kaipu-ops --remote
