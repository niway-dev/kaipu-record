/** The feature flags this server knows: Admin Kit stores state and grants only for these keys. */
import type { FeatureRegistry } from "niway-admin-kit/features";

export const featureRegistry = {
  "synced-workspaces": { default: false },
  "workspace-directory": { default: false },
  "cloud-uploads": { default: false },
  "library-sweep": { default: false },
} as const satisfies FeatureRegistry;
