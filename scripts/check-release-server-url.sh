#!/usr/bin/env bash
# Why only this address: apps/documentation/src/content/docs/features/server-profiles.md
set -euo pipefail

OFFICIAL="https://kaipu.app"

if [ "${MAIN_VITE_SERVER_URL:-}" != "$OFFICIAL" ]; then
  echo "::error::MAIN_VITE_SERVER_URL must be exactly $OFFICIAL — set it in the production Environment"
  exit 1
fi
