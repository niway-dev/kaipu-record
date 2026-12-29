#!/usr/bin/env bash
WRANGLER_VERSION="4.148.0"

install_pinned_wrangler() {
  bun add -g "wrangler@$WRANGLER_VERSION" >/dev/null
  WRANGLER="$(bun pm bin -g)/wrangler"
  installed="$("$WRANGLER" --version 2>/dev/null | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -1 || true)"
  if [ "$installed" != "$WRANGLER_VERSION" ]; then
    echo "::error::expected wrangler $WRANGLER_VERSION at $WRANGLER, found '${installed:-none}'" >&2
    exit 1
  fi
  echo "Using wrangler $installed from $WRANGLER"
}
