import posthog, { type CaptureResult, type PostHogConfig } from "posthog-js";
// Bundled, not lazy-loaded: the SDK would fetch it from PostHog's script origin, which the
// renderer CSP (script-src 'self') blocks, and exception autocapture would stay silently off.
import "posthog-js/dist/exception-autocapture";
import {
  DEFAULT_PRODUCT,
  DEFAULT_SURFACE,
  isReleaseFlag,
  scrubEventProperties,
  scrubPersonalPathsDeep,
  type FlagName,
} from "@shared/analytics";
import { redactServer, serverIdentityStrings } from "@shared/server-context";
import type { FlagOverrides } from "@shared/flag-overrides";

/**
 * Two switches, on purpose (NIW2-849). `initialized`: the SDK is running, so remote feature
 * flags load and read. `capturing`: the user's "Share usage and crash reports" preference is
 * on, so events and crash reports leave the app. Turning the preference off stops the second
 * and never the first: a Mac keeps asking which features are on for it.
 */
let initialized = false;
/** The preference as last applied; `null` before the first call. */
let capturing: boolean | null = null;
/** Subscribers to flag (re)loads; PostHog calls them all through one subscription. */
const flagListeners = new Set<() => void>();
/** `identify` has run: it creates the person profile, so it only runs with the preference on. */
let identified = false;

/** What the config depends on besides the host. */
export interface PosthogConfigInput {
  /** The Mac's random id: PostHog's distinct id, so flags that target a device id match. */
  deviceId: string;
  /** The preference at launch: off starts PostHog opted out of capturing. */
  capturing: boolean;
}

/** Addresses and names of servers other than this window's own (features/server-profiles). */
const hiddenStrings = new Set<string>();

/** Keep these strings out of every event from now on. */
export function hideFromAnalytics(strings: readonly string[]): void {
  for (const value of strings) hiddenStrings.add(value);
}

/**
 * Runs on every event just before it is sent. Strips personal file paths (`/Users/<name>/…`)
 * from everything inside (an exception message, a stack frame, a context value) and drops the
 * item-id properties, which can spell a recording's name.
 */
export function scrubEventBeforeSend(event: CaptureResult | null): CaptureResult | null {
  if (!event?.properties) return event;
  const properties = scrubEventProperties(event.properties);
  // The server this window was opened for (features/server-profiles).
  const server = typeof window === "undefined" ? undefined : window.electronAPI?.server;
  if (!server) return { ...event, properties };
  const own = server.kind === "custom" ? serverIdentityStrings(server) : [];
  const hidden = [...own, ...hiddenStrings];
  return { ...event, properties: redactServer(properties, server.kind, hidden) };
}

/** Where PostHog keeps the first page's URL and referrer, and the two older shapes it replaced. */
const INITIAL_INFO_KEYS = [
  "$initial_person_info",
  "$initial_campaign_params",
  "$initial_referrer_info",
];

/**
 * PostHog stores the URL of the first page it saw and sends it with every flags request as
 * `$initial_current_url`, `$initial_pathname` and so on. `before_send` never sees that request,
 * and in a packaged build the URL can sit under the user's home folder (a per-user install on
 * Windows), so with the preference off it would send the install path. Called right after
 * `init`, before the first flags request, so what is stored and what is sent are scrubbed.
 */
export function scrubStoredInitialInfo(): void {
  const persistence = posthog.persistence;
  if (!persistence) return;
  for (const key of INITIAL_INFO_KEYS) {
    const stored = persistence.props?.[key];
    if (stored) persistence.register({ [key]: scrubPersonalPathsDeep(stored) });
  }
}

/** Privacy-locked config. Pure + exported so the privacy guarantees are tested. */
export function buildPosthogConfig(
  host: string | undefined,
  input: PosthogConfigInput,
): Partial<PostHogConfig> {
  return {
    // `||`, not `??`: an unset CI variable is inlined as "", which is not a host.
    api_host: host || "https://us.i.posthog.com",
    autocapture: false, // never capture DOM/clicks — could leak recorded UI
    capture_pageview: false,
    disable_session_recording: true, // never record the screen-recorder's own screen
    capture_exceptions: true, // PostHog Error Tracking autocapture
    person_profiles: "always",
    // The router puts ids in the hash (`#/library/<id>`), and a local id is a file-name stem.
    // Without this the hash travels in `$current_url` and in the stored first-page URL.
    disable_capture_url_hashes: true,
    // Off at launch: PostHog starts opted out, so no event or crash report can leave. Flags do
    // not depend on this switch; they load either way.
    opt_out_capturing_by_default: !input.capturing,
    // The device id is the distinct id from the first request, so flags that target it match
    // without an `identify` (which would create a person profile and send an event).
    bootstrap: input.deviceId ? { distinctID: input.deviceId } : {},
    before_send: scrubEventBeforeSend,
  };
}

/**
 * Apply Settings → App → Share usage and crash reports. No-op if the key is absent (the app
 * runs offline-normal). The first call initializes PostHog whatever the value, so remote
 * flags work with the preference off; the value only decides whether capturing is opted in.
 * The first call with the preference on also registers identity super-properties (so
 * events/errors can be filtered by product/surface across future backends) and identifies
 * the Mac by its random device id.
 */
export function setAnalyticsEnabled(enabled: boolean, deviceId: string): void {
  const key = import.meta.env.VITE_POSTHOG_KEY;
  if (!key || enabled === capturing) return;
  capturing = enabled;
  if (!initialized) {
    initialized = true;
    posthog.init(
      key,
      buildPosthogConfig(import.meta.env.VITE_POSTHOG_HOST, { deviceId, capturing: enabled }),
    );
    scrubStoredInitialInfo();
    posthog.onFeatureFlags(() => flagListeners.forEach((listener) => listener()));
    posthog.register({
      product: import.meta.env.VITE_POSTHOG_PRODUCT ?? DEFAULT_PRODUCT,
      surface: import.meta.env.VITE_POSTHOG_SURFACE ?? DEFAULT_SURFACE,
    });
  }
  // The consent persists in PostHog's storage, so each launch states it explicitly.
  if (!enabled) {
    if (!posthog.has_opted_out_capturing()) posthog.opt_out_capturing();
    return;
  }
  if (deviceId && !identified) {
    identified = true;
    posthog.identify(deviceId);
  }
  if (posthog.has_opted_out_capturing()) posthog.opt_in_capturing();
}

/**
 * Send an exception with the full technical payload (developer channel). No-op if disabled.
 * In development it is also printed: the CSP blocks PostHog there, so otherwise a caught
 * error (an export failure, say) leaves no trace anywhere.
 */
export function captureException(error: unknown, context?: Record<string, unknown>): void {
  if (import.meta.env.DEV) console.error("[captureException]", context ?? {}, error);
  if (!capturing) return;
  posthog.captureException(error, context);
}

/**
 * Send a named product event with structured properties (developer channel) —
 * for diagnostics that aren't errors, e.g. a rare state we couldn't reproduce
 * locally and want to catch in the wild. No-op if analytics is disabled.
 */
export function captureEvent(name: string, props?: Record<string, unknown>): void {
  if (!capturing) return;
  posthog.capture(name, props);
}

/** The overrides main holds, once known (pushed after a toggle, or fetched on first use). */
let liveOverrides: FlagOverrides | null = null;
let overridesSubscribed = false;

/**
 * The active overrides: what main holds once this window has heard from it, else the launch
 * set the preload read (`KAIPU_FLAG_OVERRIDES`). Unpackaged builds only; always empty in a
 * packaged one. In a dev build the first call also starts listening to main (see
 * `subscribeToOverrideChanges`).
 */
export function currentFlagOverrides(): FlagOverrides {
  subscribeToOverrideChanges();
  return liveOverrides ?? window.electronAPI?.flagOverrides ?? {};
}

function setLiveOverrides(overrides: FlagOverrides): void {
  liveOverrides = overrides;
  for (const listener of flagListeners) listener();
}

/**
 * Once per window: listen for toggles, and ask main for its current set. The launch arguments
 * are frozen when the window is created, so a toggle made earlier, or a reload of this window,
 * would otherwise leave it showing a stale set. A push that arrives first is newer than the
 * snapshot's answer and wins.
 */
function subscribeToOverrideChanges(): void {
  // Dev builds only: a packaged build has no live overrides (main refuses them and the page is
  // not routed), so it should not listen or ask main for an answer that is always empty.
  if (overridesSubscribed || !import.meta.env.DEV) return;
  const api = window.electronAPI;
  if (!api?.onFlagOverridesChanged) return;
  overridesSubscribed = true;
  let heardFromMain = false;
  api.onFlagOverridesChanged((overrides) => {
    heardFromMain = true;
    setLiveOverrides(overrides);
  });
  api
    .getFlagOverrides?.()
    .then((overrides) => {
      if (!heardFromMain) setLiveOverrides(overrides);
    })
    .catch(() => {
      // No answer: the launch set stays in force.
    });
}

/** Where a flag's effective value comes from, in the order `isFlagEnabled` reads them. */
export type FlagSource = "override" | "admin" | "ops" | "posthog" | "default";

/**
 * The mode this window was launched in (features/admin-mode): true in Admin mode. It is the launch
 * argument main set before any window existed, read synchronously from the preload and fixed
 * for the session. It is never the live `adminMode` setting: changing that, or signing out,
 * changes nothing here until the next launch, so every window and main agree and a latched
 * consumer (the screenshot editor) can never see the other mode.
 */
function adminModeAtLaunch(): boolean {
  return window.electronAPI?.adminMode === true;
}

const currentPlatform = () => window.electronAPI?.platform;

/**
 * The effective value of a flag and which layer decided it: dev override, then a `true` code
 * default, then Admin mode (every release flag on), then the ops panel (on or off for everyone),
 * then PostHog, then the code default.
 *
 * A flag whose default is `true` on this OS has graduated there: PostHog is not consulted, so
 * a `false` it holds for other users (an "owner devices only" rollout meant for another OS)
 * cannot turn the feature off. Such a flag is not a release flag on `platform`, so it also
 * skips the Admin layer. Only a dev override beats it.
 */
export function flagState(
  name: FlagName,
  fallback: boolean,
  platform = currentPlatform(),
): { value: boolean; source: FlagSource } {
  const override = currentFlagOverrides()[name];
  if (override !== undefined) return { value: override, source: "override" };
  if (fallback) return { value: true, source: "default" };
  if (adminModeAtLaunch() && isReleaseFlag(name, platform)) return { value: true, source: "admin" };
  const ops = window.electronAPI?.opsFlags?.[name];
  if (ops !== undefined) return { value: ops === "on", source: "ops" };
  if (initialized) {
    const value = posthog.isFeatureEnabled(name);
    if (value !== undefined) return { value, source: "posthog" };
  }
  return { value: fallback, source: "default" };
}

/**
 * Read a flag, returning `fallback` while unresolved or when the build has no PostHog key.
 * It does not depend on the usage-and-crash-reports preference. An override (unpackaged
 * builds only: `KAIPU_FLAG_OVERRIDES` at launch, or the Developer page while running) wins
 * over everything. A `true` `fallback` is final without PostHog, and otherwise Admin mode
 * and then the ops panel win over PostHog, initialized or not (see `flagState`).
 */
export function isFlagEnabled(name: FlagName, fallback: boolean): boolean {
  return flagState(name, fallback).value;
}

/**
 * Subscribe to flag changes: PostHog (re)loads, and, in a dev build, overrides changed from
 * the Developer page. Returns an unsubscribe fn. A component usually mounts before the
 * settings arrive and PostHog starts, so listeners are kept here and wired to PostHog once it
 * does, instead of being dropped.
 */
export function onFlagsChanged(callback: () => void): () => void {
  flagListeners.add(callback);
  subscribeToOverrideChanges();
  return () => {
    flagListeners.delete(callback);
  };
}
