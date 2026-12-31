/** `ICloudAccessRepository` for an action, over `cloud/access.ts`. */
import type { ICloudAccessRepository } from "@kaipu/domain/repositories";

import { internal } from "../_generated/api";
import type { RunCtx } from "./cloudAssetRepository";

export class ConvexCloudAccessRepository implements ICloudAccessRepository {
  constructor(private ctx: RunCtx) {}

  async hasAccess(userId: string): Promise<boolean> {
    return this.ctx.runQuery(internal.cloud.access.hasAccess, { userId });
  }

  async getControl(): Promise<{ uploadsEnabled: boolean }> {
    return this.ctx.runQuery(internal.cloud.access.getControl, {});
  }
}
