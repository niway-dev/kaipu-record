#!/usr/bin/env bash
# A desktop release bakes MAIN_VITE_SERVER_URL into the binary, and that origin identifies each
# user's profile (features/server-profiles). A wrong value cannot be fixed by a later release
# without signing people out, so every build job refuses anything but the official address.
set -euo pipefail

OFFICIAL="https://kaipu.app"

if [ "${MAIN_VITE_SERVER_URL:-}" != "$OFFICIAL" ]; then
  echo "::error::MAIN_VITE_SERVER_URL must be exactly $OFFICIAL — set it in the production Environment"
  exit 1
fi
