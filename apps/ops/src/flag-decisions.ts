import { WorkerEntrypoint } from "cloudflare:workers";
import { featureRegistry } from "./feature-registry";
import type { Env } from "./worker";

export type FlagDecision = "on" | "off";

/**
 * Read-only RPC for the API Worker's `OPS_FLAGS` service binding. It has no `fetch`, so it answers
 * no HTTP request and adds no public route. See features/ops-panel.md.
 */
export class FlagDecisions extends WorkerEntrypoint<Env> {
  /**
   * What ops decided for one Kaipu user, or for a signed-out caller. On and Off are for everyone;
   * Targeted, or never saved, is `on` for the people picked in "Manage people" and left out for the
   * rest, because ops does not decide for them.
   */
  async read(userId?: string): Promise<Record<string, FlagDecision>> {
    const [states, grants] = await this.env.DB.batch<{ key: string; mode: string }>([
      this.env.DB.prepare('select "key", "mode" from "featureState"'),
      this.env.DB.prepare(
        `select "key", 'on' as "mode" from "featureGrant" where "userId" = ? and "source" = 'granted'`,
      ).bind(userId ?? ""),
    ]);
    const decisions: Record<string, FlagDecision> = {};
    // Grants first, so a saved On or Off wins over them.
    for (const { key, mode } of [...grants!.results, ...states!.results]) {
      if (!Object.hasOwn(featureRegistry, key)) continue;
      if (mode === "on" || mode === "off") decisions[key] = mode;
    }
    return decisions;
  }
}
