// Rationale and contracts: features/cloud-transfers.md
import type { UploadMode } from "@shared/types";
import type { LibraryVault } from "../../library/library-vault";
import type { EnqueueInspection, TransferSourcePort } from "./transfer-service";
import type { UploadSourceResolution } from "./upload-runner";

export type SourceVaultResult =
  | { kind: "ok"; vault: LibraryVault }
  | { kind: "unavailable" }
  | { kind: "unverified" };

export interface SourcePortDeps {
  uploadMode(workspaceId: string): Promise<UploadMode>;
  resolveVault(workspaceId: string): Promise<SourceVaultResult>;
}

export function createSourcePort(deps: SourcePortDeps): TransferSourcePort {
  return {
    async inspect(workspaceId, localId): Promise<EnqueueInspection> {
      if ((await deps.uploadMode(workspaceId)) === "local-only") return { kind: "local-only" };
      const resolved = await deps.resolveVault(workspaceId);
      if (resolved.kind !== "ok") return { kind: "workspace-unavailable" };
      const vault = resolved.vault;
      try {
        const item = await vault.describe(localId);
        if (!item) return { kind: "not-found" };
        if (item.metadataIssue) return { kind: "metadata-issue" };
        if (item.kind === "gif") return { kind: "gif" };
        if (item.stillCopying) return { kind: "still-copying" };
        if (item.evicted === "media") return { kind: "evicted" };
        const offloaded = await vault.evictedAmong([item.filePath]);
        if (offloaded.has(item.filePath)) return { kind: "evicted" };
        return { kind: "ok", assetId: item.assetId };
      } catch {
        return { kind: "not-found" };
      }
    },

    async resolve(workspaceId, assetId): Promise<UploadSourceResolution> {
      if ((await deps.uploadMode(workspaceId)) === "local-only") return { kind: "local-only" };
      const resolved = await deps.resolveVault(workspaceId);
      if (resolved.kind !== "ok") return { kind: "workspace-unavailable" };
      const vault = resolved.vault;
      try {
        const id = await vault.resolveAssetId(assetId);
        if (!id) return { kind: "not-found" };
        const item = await vault.describe(id);
        if (!item) return { kind: "not-found" };
        if (item.metadataIssue) return { kind: "metadata-issue" };
        if (item.kind === "gif") return { kind: "gif" };
        if (item.kind !== "recording" && item.kind !== "screenshot") return { kind: "not-found" };
        if (item.stillCopying) return { kind: "still-copying" };
        const thumbnailPath = item.kind === "recording" ? vault.thumbnailPath(id) : null;
        const probes = thumbnailPath ? [item.filePath, thumbnailPath] : [item.filePath];
        const offloaded = await vault.evictedAmong(probes);
        if (item.evicted === "media" || offloaded.has(item.filePath)) {
          return { kind: "evicted" };
        }
        return {
          kind: "ok",
          source: {
            workspaceId,
            assetId: item.assetId,
            localId: id,
            kind: item.kind,
            title: item.title,
            durationSeconds: item.durationSeconds,
            derivedFromAssetId: item.derivedFromAssetId,
            filePath: item.filePath,
            thumbnailPath: thumbnailPath && !offloaded.has(thumbnailPath) ? thumbnailPath : null,
          },
        };
      } catch {
        return { kind: "not-found" };
      }
    },
  };
}
