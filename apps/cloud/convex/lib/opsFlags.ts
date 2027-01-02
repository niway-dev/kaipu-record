/**
 * Reads the ops switches from the Admin Kit component for `GET /api/v1/flags`; `available` is
 * false only when the read or session lookup fails. See features/ops-panel.md.
 */
import type { OpsFlagDecision, OpsFlags } from "@kaipu/domain/schemas";
import { createConvexComponentStore } from "niway-admin-kit-convex";

import { components } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { featureRegistry } from "./featureRegistry";

const KEYS = Object.keys(featureRegistry);

interface FeatureStateRow {
  key: string;
  mode: string;
}

interface FeatureGrantRow {
  key: string;
  source: string;
}

export async function readOpsFlags(
  ctx: ActionCtx,
  userId: () => Promise<string | undefined>,
): Promise<OpsFlags> {
  const unavailable: OpsFlags = { available: false, flags: {} };
  try {
    const user = await userId();
    const store = createConvexComponentStore<ActionCtx>(components.adminKit);
    const [states, grants] = await Promise.all([
      store.store<FeatureStateRow>(ctx, "featureState").findMany({
        where: [{ field: "key", operator: "in", value: KEYS }],
        limit: KEYS.length,
      }),
      user === undefined
        ? Promise.resolve([])
        : store.store<FeatureGrantRow>(ctx, "featureGrant").findMany({
            where: [
              { field: "userId", value: user },
              { field: "key", operator: "in", value: KEYS },
            ],
            limit: KEYS.length,
          }),
    ]);
    const flags: Record<string, OpsFlagDecision> = {};
    const apply = (key: string, mode: string) => {
      if (!Object.hasOwn(featureRegistry, key)) return;
      if (mode === "on" || mode === "off") flags[key] = mode;
    };
    // Grants first, so a saved On or Off wins over them.
    for (const grant of grants) {
      if (grant.source === "granted") apply(grant.key, "on");
    }
    for (const state of states) apply(state.key, state.mode);
    return { available: true, flags };
  } catch (error) {
    // The class only: a failure must not log an account id or a secret.
    console.error("flags: read failed", error instanceof Error ? error.name : "error");
    return unavailable;
  }
}
