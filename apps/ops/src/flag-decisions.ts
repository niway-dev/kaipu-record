import { WorkerEntrypoint } from "cloudflare:workers";
import { featureRegistry } from "./feature-registry";
import type { Env } from "./worker";

export type FlagDecision = "on" | "off";

/**
 * Read-only RPC for the API Worker's `OPS_FLAGS` service binding. It has no `fetch`, so it answers
 * no HTTP request and adds no public route. See features/ops-panel.md.
 */
export class FlagDecisions extends WorkerEntrypoint<Env> {
  /** Registry flags set to On or Off. Targeted, or never saved, is left out: ops does not decide. */
  async read(): Promise<Record<string, FlagDecision>> {
    const { results } = await this.env.DB.prepare('select "key", "mode" from "featureState"').all<{
      key: string;
      mode: string;
    }>();
    const decisions: Record<string, FlagDecision> = {};
    for (const { key, mode } of results) {
      if (!Object.hasOwn(featureRegistry, key)) continue;
      if (mode === "on" || mode === "off") decisions[key] = mode;
    }
    return decisions;
  }
}
