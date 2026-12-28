import type { FeatureRegistry } from "niway-admin-kit/features";

/**
 * Flags served by the API at `/api/auth/features/*`. Both default to false.
 * No client reads them yet: the desktop still uses PostHog with per-OS defaults, so
 * switching these changes nothing in any client until a follow-up wires the desktop.
 */
export const featureRegistry = {
  "synced-workspaces": { default: false },
  "workspace-directory": { default: false },
} as const satisfies FeatureRegistry;
