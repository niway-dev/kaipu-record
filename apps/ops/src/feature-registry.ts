import type { FeatureRegistry } from "niway-admin-kit/features";

// No client reads these yet (desktop still uses PostHog); see features/ops-panel.md.
export const featureRegistry = {
  "synced-workspaces": { default: false },
  "workspace-directory": { default: false },
} as const satisfies FeatureRegistry;
