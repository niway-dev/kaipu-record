#!/usr/bin/env bash
# Runs `bun <args>` only on a Bun that has `lint` and `fmt` built in. Older releases read
# `bun lint` as "run the lint script", which calls itself until the machine runs out of processes.
minimum="1.5.0"
found="$(bun --version)"
if [ "$(printf '%s\n%s\n' "$minimum" "$found" | sort -V | head -n 1)" != "$minimum" ]; then
  echo "Bun $minimum or newer is required (found $found). Run: bun upgrade" >&2
  exit 1
fi
exec bun "$@"
