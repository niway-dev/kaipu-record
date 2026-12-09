import { activeEvictionProbe } from "../workspaces";
import { EvictionCache } from "./dataless";

/**
 * Evicted files of the active synced workspace, remembered briefly so a grid costs a few `stat`
 * calls. The media protocol's gate and a finished "Download" share it, so a download that ends
 * drops the answer the protocol would otherwise refuse with for `ttlMs`.
 */
export const evictions = new EvictionCache(
  (paths) => activeEvictionProbe()?.(paths) ?? Promise.resolve(new Set()),
);
