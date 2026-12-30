/**
 * Parsing for the `kaipu://` links the operating system hands to the app.
 *
 * Pure on purpose: no Electron import, so every platform's way of delivering the link (macOS
 * `open-url`, Windows/Linux argv, cold start) can be unit-tested with plain strings.
 *
 * No link does anything today. Browser sign-in comes back over a listener on this computer
 * (services/loopback-listener.ts); the scheme stays registered for reserved links.
 */

import { DESKTOP_AUTH_SCHEME } from "@kaipu/domain/constants";

export const DEEP_LINK_SCHEME = DESKTOP_AUTH_SCHEME;

export interface DeepLink {
  /** The path of the link, without its query or fragment (e.g. `/billing/refresh`). */
  path: string;
}

/** True when `value` looks like one of our links — the cheap test used to pick it out of argv. */
export function isDeepLink(value: unknown): value is string {
  return typeof value === "string" && value.toLowerCase().startsWith(`${DEEP_LINK_SCHEME}:`);
}

/** Parse one URL string. Null when it is not a Kaipu link at all. */
export function parseDeepLink(raw: string): DeepLink | null {
  if (!isDeepLink(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== `${DEEP_LINK_SCHEME}:`) return null;

  // `kaipu:/billing/refresh` has an empty host and the path in `pathname`; `kaipu://billing/…`
  // parses "billing" as the host. Accept both.
  const path = `/${url.hostname}${url.pathname}`.replace(/\/{2,}/g, "/").replace(/\/$/, "");
  return { path };
}

/**
 * The first Kaipu link in a command line. On Windows and Linux the OS launches the app (or the
 * running copy, via `second-instance`) with the link as an argument; in dev there are extra
 * leading arguments (the app path, flags), so the link is searched for, not assumed last.
 */
export function findDeepLinkInArgv(argv: readonly string[]): string | null {
  return argv.find(isDeepLink) ?? null;
}
