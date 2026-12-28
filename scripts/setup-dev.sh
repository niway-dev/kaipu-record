#!/usr/bin/env bash
# Checks the global tools this repo needs. It NEVER installs anything.
#
# Why check instead of install: an install script that downloads binaries is a
# supply-chain surface — it runs before you have read it, and a fallback that
# curls a release tarball has no checksum to verify against, unlike the package
# manager it is standing in for. Printing the command you should run keeps the
# decision (and the verification) with you.
#
# Everything from `bun install` is out of scope — this covers only what has to
# exist on the machine beforehand.
set -uo pipefail

# --- required tools ---------------------------------------------------------
# One entry per tool:  name | min version | why it is needed | install command
# Leave the version empty to check presence only.
REQUIRED=(
  "bun|1.3.4|runs every script and the workspace install|https://bun.sh"
)

# Optional: absence is reported but does not fail the check.
OPTIONAL=(
  "infisical|0.40.0|maintainers only: bun env:pull reads secrets from Infisical|brew install infisical/get-cli/infisical"
  "gh||opening and reviewing pull requests|brew install gh"
  "ffmpeg||the UI catalog's fixture video (apps/kaipu-record/ui-catalog/fixtures)|brew install ffmpeg"
)

red=$'\033[31m'; green=$'\033[32m'; yellow=$'\033[33m'; dim=$'\033[90m'; bold=$'\033[1m'; off=$'\033[0m'
missing=0

version_of() {
  # Tools disagree on where the number sits, so take the first thing shaped
  # like a version from the first line.
  "$1" --version 2>/dev/null | head -1 | grep -oE '[0-9]+\.[0-9]+(\.[0-9]+)?' | head -1
}

version_at_least() { # $1 = found, $2 = minimum
  [ "$(printf '%s\n%s\n' "$2" "$1" | sort -V | head -1)" = "$2" ]
}

check() { # $1 = entry, $2 = "required" | "optional"
  local name min why install found
  IFS='|' read -r name min why install <<<"$1"
  min="$(echo "$min" | tr -d '[:space:]')"

  if ! command -v "$name" >/dev/null 2>&1; then
    if [ "$2" = "required" ]; then
      printf '  %s✗%s %-12s %smissing%s\n' "$red" "$off" "$name" "$red" "$off"
      printf '       %sneeded for:%s %s\n' "$dim" "$off" "$why"
      printf '       %sinstall:%s    %s\n\n' "$dim" "$off" "$install"
      missing=$((missing + 1))
    else
      printf '  %s·%s %-12s %snot installed — %s%s\n' "$yellow" "$off" "$name" "$dim" "$why" "$off"
    fi
    return
  fi

  found="$(version_of "$name")"
  if [ -n "$min" ] && [ -n "$found" ] && ! version_at_least "$found" "$min"; then
    if [ "$2" = "optional" ]; then
      printf '  %s·%s %-12s %s %s(maintainers need >= %s: %s)%s\n' "$yellow" "$off" "$name" "$found" "$dim" "$min" "$install" "$off"
      return
    fi
    printf '  %s✗%s %-12s %s %s(need >= %s)%s\n' "$red" "$off" "$name" "$found" "$red" "$min" "$off"
    printf '       %supgrade:%s    %s\n\n' "$dim" "$off" "$install"
    missing=$((missing + 1))
    return
  fi

  printf '  %s✓%s %-12s %s\n' "$green" "$off" "$name" "${found:-present}"
}

printf '\n%sRequired tools%s\n' "$bold" "$off"
for entry in "${REQUIRED[@]}"; do check "$entry" required; done

printf '\n%sOptional%s\n' "$bold" "$off"
for entry in "${OPTIONAL[@]}"; do check "$entry" optional; done

if [ "$missing" -gt 0 ]; then
  printf '\n%s%d tool(s) missing.%s Install them with the commands above, then re-run.\n\n' "$red" "$missing" "$off"
  exit 1
fi

# --- native dependencies ----------------------------------------------------
# `uiohook-napi` is patched (root `package.json` `patchedDependencies`): `bun
# install` patches its C sources, and only an explicit rebuild compiles them
# (scripts/rebuild-native.sh; it used to be a `postinstall`). This is the thing
# that has to notice the rebuild is pending.
#
# Reported, never run: the rebuild invokes a C compiler, and the decision to do
# that stays with you — the same rule the tool checks above follow.
#
# Not fatal, and that is the trap. Without it the app still runs: the shipped
# prebuild is a N-API module, Electron loads it fine, and you get the UNPATCHED
# hook — the `uIOhook.start()` deadlock that freezes the whole app at "start
# recording". Nothing in the UI tells you. The stamp carries the Electron version
# and a hash of the patches (scripts/native-deps-stamp.sh), so a bump of either
# shows up here.
printf '\n%sDesktop native dependencies%s\n' "$bold" "$off"
native_app_dir="apps/kaipu-record"
native_stamp="$native_app_dir/node_modules/.native-deps-electron-version"
native_electron_pkg="$native_app_dir/node_modules/electron/package.json"

if [ ! -f "$native_electron_pkg" ]; then
  printf '  %s·%s %-12s %snot installed yet — run bun install first%s\n' \
    "$yellow" "$off" "electron" "$dim" "$off"
else
  native_expected="$(bash scripts/native-deps-stamp.sh 2>/dev/null || echo "")"
  native_built_for="$(cat "$native_stamp" 2>/dev/null || echo "")"
  if [ -n "$native_expected" ] && [ "$native_built_for" = "$native_expected" ]; then
    printf '  %s✓%s %-12s built for %s\n' "$green" "$off" "uiohook-napi" "$native_expected"
  else
    if [ -z "$native_built_for" ]; then
      printf '  %s·%s %-12s %snot built for Electron yet%s\n' \
        "$yellow" "$off" "uiohook-napi" "$dim" "$off"
    else
      printf '  %s·%s %-12s %sbuilt for %s, expected %s%s\n' \
        "$yellow" "$off" "uiohook-napi" "$dim" "$native_built_for" "$native_expected" "$off"
    fi
    printf '       %swithout it:%s the unpatched hook runs — start() can deadlock the app\n' "$dim" "$off"
    printf '       %srun:%s        bun run rebuild:native\n' "$dim" "$off"
  fi
fi

# --- UI catalog reminder ----------------------------------------------------
# When the private catalog repository was last recounted, and whether a newer desktop release
# exists. A reminder, never a failure: no access, no repository yet or no bun all print nothing
# that stops the setup. The status command bounds its own git clone (5 s here), so an
# unreachable host cannot hold this script up.
printf '\n%sUI catalog%s\n' "$bold" "$off"
if command -v bun >/dev/null 2>&1; then
  (cd "$native_app_dir" && UI_CATALOG_STATUS_TIMEOUT_MS=5000 bun run --silent ui-catalog:status 2>/dev/null) \
    | sed 's/^/  /' || true
else
  printf '  %s·%s %snot checked (bun missing)%s\n' "$yellow" "$off" "$dim" "$off"
fi

# --- Infisical access -------------------------------------------------------
# Presence is not access. One real read proves the binary works, the session is
# valid, and this machine can reach the project — three failures that otherwise
# surface much later as a confusing crash inside an unrelated script.
#
# Neither is required: contributors without Infisical access copy a committed
# .env.example where an app has one, and maintainers pull every file at once.
print_contributor_route() {
  printf '\n  %sContributor without Infisical access:%s\n' "$bold" "$off"
  printf '    bun run verify needs no .env.\n'
  printf '    An app with a committed template gets one from its example:\n'
  printf '      %scp apps/kaipu-record/.env.example apps/kaipu-record/.env%s\n' "$bold" "$off"
  printf '    %sapps/console, apps/kaipu-record, apps/server-hono and apps/web-hono have one;%s\n' "$dim" "$off"
  printf '    %spackages/infra-db/.env has none.%s\n' "$dim" "$off"
  printf '    %sThe desktop example works as copied; the others need your own values filled in.%s\n' "$dim" "$off"
}

printf '\n%sInfisical access%s\n' "$bold" "$off"
if command -v infisical >/dev/null 2>&1 && infisical secrets --env=dev --recursive --silent >/dev/null 2>&1; then
  printf '  %s✓%s can read the dev environment\n' "$green" "$off"
  printf '\n%sReady.%s  bun run dev\n\n' "$bold" "$off"
else
  if command -v infisical >/dev/null 2>&1; then
    printf '  %s·%s cannot read the dev environment (maintainer access missing)\n' "$yellow" "$off"
  else
    printf '  %s·%s not checked — infisical is not installed (maintainers only)\n' "$yellow" "$off"
  fi
  print_contributor_route
  printf '\n  %sMaintainer:%s\n' "$bold" "$off"
  if ! command -v infisical >/dev/null 2>&1; then
    printf '    Install the CLI: %sbrew install infisical/get-cli/infisical%s\n' "$dim" "$off"
  fi
  printf '    Log in, then from the repo root run:\n'
  printf '      %sinfisical login%s\n' "$bold" "$off"
  printf '      %sbun env:pull%s\n' "$bold" "$off"
  printf '    %sAlready logged in? Confirm you have access to project%s\n' "$dim" "$off"
  printf '    %s%s%s\n\n' "$dim" "$(grep -o '"workspaceId": *"[^"]*"' .infisical.json 2>/dev/null | cut -d'"' -f4)" "$off"
  printf '%sSetup checks passed.%s\n\n' "$bold" "$off"
fi
