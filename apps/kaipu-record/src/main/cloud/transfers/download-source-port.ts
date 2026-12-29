// Rationale and contracts: features/cloud-transfers.md
import { rm } from "node:fs/promises";
import type { CloudCatalogEntry } from "@shared/types/library-item";
import type { LibraryVault } from "../../library/library-vault";
import { trashEntryForAsset } from "../../library/vault-trash";
import type { SourceVaultResult } from "./source-port";
import {
  downloadPartPath,
  type DownloadLocation,
  type DownloadResolution,
  type DownloadSourcePort,
} from "./download-runner";

export interface DownloadSourcePortDeps {
  resolveVault(workspaceId: string): Promise<SourceVaultResult>;
  catalog(): { read(userId: string): Promise<CloudCatalogEntry[] | null> };
}

export function createDownloadSourcePort(deps: DownloadSourcePortDeps): DownloadSourcePort {
  const openVault = async (workspaceId: string): Promise<LibraryVault | null> => {
    const resolved = await deps.resolveVault(workspaceId);
    return resolved.kind === "ok" ? resolved.vault : null;
  };

  const catalogEntry = async (
    userId: string,
    assetId: string,
  ): Promise<CloudCatalogEntry | null> => {
    const entries = await deps.catalog().read(userId);
    return entries?.find((entry) => entry.assetId === assetId) ?? null;
  };

  const isLocal = async (vault: LibraryVault, assetId: string): Promise<boolean> => {
    try {
      return (await vault.resolveAssetId(assetId)) !== null;
    } catch {
      return true; // an unreadable vault is not proof the item is cloud-only
    }
  };

  return {
    catalogEntry,

    async location(workspaceId, assetId): Promise<DownloadLocation> {
      const vault = await openVault(workspaceId);
      if (!vault) return { kind: "no-vault" };
      const trashed = await trashEntryForAsset(vault, assetId).catch(() => null);
      if (trashed) {
        return { kind: "trashed", entryId: trashed.entryId, restorable: trashed.restorable };
      }
      if (await isLocal(vault, assetId)) return { kind: "local" };
      return { kind: "cloud" };
    },

    async resolve(workspaceId, userId, assetId): Promise<DownloadResolution> {
      const vault = await openVault(workspaceId);
      if (!vault) return { kind: "vault-unavailable" };
      const trashed = await trashEntryForAsset(vault, assetId).catch(() => null);
      if (trashed) {
        return {
          kind: "in-trash",
          entryId: trashed.entryId,
          restorable: trashed.restorable,
        };
      }
      if (await isLocal(vault, assetId)) return { kind: "already-local" };
      const asset = await catalogEntry(userId, assetId);
      if (!asset) return { kind: "not-in-cloud" };
      return { kind: "ok", asset, vault };
    },

    async cleanupPart(workspaceId, transferId): Promise<void> {
      const vault = await openVault(workspaceId).catch(() => null);
      if (!vault) return;
      await rm(downloadPartPath(vault, transferId), { force: true }).catch(() => {});
    },
  };
}
