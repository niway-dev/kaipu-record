import type { FeatureRegistry } from "niway-admin-kit/features";

export const featureRegistry = {
  "synced-workspaces": { default: false },
  "workspace-directory": { default: false },
} as const satisfies FeatureRegistry;
