// Rationale and contracts: features/cloud-transfers.md
import { createHash } from "node:crypto";
import { mkdir, open, rm, statfs as nodeStatfs } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { CloudCatalogEntry } from "@shared/types/library-item";
import type { TransferErrorKind } from "@shared/types/cloud-transfers";
import type { MaterialiseCloudInput } from "../../library/library-vault";
import { isCloudAssetsError, type DownloadUrlResult } from "./cloud-assets-client";

/** A catalog entry is all the metadata download needs. */
export type DownloadAsset = CloudCatalogEntry;

export interface DownloadVault {
  readonly directory: string;
  readonly synced: boolean;
  readonly stagingDirectory: string | null;
  materialiseFromCloud(input: MaterialiseCloudInput): Promise<{ id: string; filePath: string }>;
}

export type DownloadLocation =
  | { kind: "cloud" }
  | { kind: "local" }
  | { kind: "trashed"; entryId: string }
  | { kind: "no-vault" };

export type DownloadResolution =
  | { kind: "ok"; asset: DownloadAsset; vault: DownloadVault }
  | { kind: "vault-unavailable" }
  | { kind: "not-in-cloud" }
  | { kind: "already-local" }
  | { kind: "in-trash"; entryId: string };

export interface DownloadSourcePort {
  catalogEntry(userId: string, assetId: string): Promise<DownloadAsset | null>;
  location(workspaceId: string, assetId: string): Promise<DownloadLocation>;
  resolve(workspaceId: string, userId: string, assetId: string): Promise<DownloadResolution>;
  cleanupPart(workspaceId: string, transferId: string): Promise<void>;
}

export interface DownloadRunnerFs {
  statfs(path: string): Promise<{ bavail: number | bigint; bsize: number | bigint }>;
}

export interface DownloadRunnerDeps {
  resolve(workspaceId: string, assetId: string): Promise<DownloadResolution>;
  downloadUrl(assetId: string): Promise<DownloadUrlResult>;
  fetch?: typeof fetch;
  fs?: Partial<DownloadRunnerFs>;
  isOnline?: () => boolean;
  now?: () => number;
  progressThrottleMs?: number;
}

export interface DownloadAttemptInput {
  transferId: string;
  workspaceId: string;
  assetId: string;
}

export interface DownloadAttemptHooks {
  setPreparing(): void | Promise<void>;
  setDownloading(totalBytes: number): void | Promise<void>;
  setProgress(doneBytes: number): void | Promise<void>;
  setVerifying(): void | Promise<void>;
  isCancelRequested(): boolean;
  signal: AbortSignal;
}

export type DownloadAttemptResult =
  | { kind: "done"; localId: string }
  | { kind: "cancelled" }
  | { kind: "unauthorized" }
  | { kind: "offline" }
  | { kind: "failed"; error: TransferErrorKind; retryable: boolean };

/** Design 50 MB headroom on the vault volume before any byte moves. */
export const DOWNLOAD_SPACE_MARGIN_BYTES = 50 * 1024 * 1024;
export const MAX_DOWNLOAD_URL_RENEWALS = 3;

/** The `.part` file lives outside a synced vault (in its scratch folder) or in `.kaipu/tmp`. */
export function downloadPartPath(
  vault: Pick<DownloadVault, "directory" | "stagingDirectory">,
  transferId: string,
): string {
  const dir = vault.stagingDirectory ?? join(vault.directory, ".kaipu", "tmp");
  return join(dir, `${transferId}.part`);
}

export function downloadExtension(contentType: string): string | null {
  const type = contentType.split(";")[0]!.trim().toLowerCase();
  switch (type) {
    case "video/mp4":
      return ".mp4";
    case "video/quicktime":
      return ".mov";
    case "video/webm":
      return ".webm";
    case "image/png":
      return ".png";
    case "image/jpeg":
      return ".jpg";
    default:
      return null;
  }
}

function freeBytesOf(info: { bavail: number | bigint; bsize: number | bigint }): number {
  const bavail = typeof info.bavail === "bigint" ? Number(info.bavail) : info.bavail;
  const bsize = typeof info.bsize === "bigint" ? Number(info.bsize) : info.bsize;
  return Math.max(0, bavail) * Math.max(0, bsize);
}

export async function runDownloadAttempt(
  input: DownloadAttemptInput,
  hooks: DownloadAttemptHooks,
  deps: DownloadRunnerDeps,
): Promise<DownloadAttemptResult> {
  const fetchFn = deps.fetch ?? fetch;
  const statfsFn = deps.fs?.statfs ?? nodeStatfs;
  const isOnline = deps.isOnline ?? (() => true);
  const now = deps.now ?? Date.now;
  const throttleMs = deps.progressThrottleMs ?? 100;

  const cancelled = (): DownloadAttemptResult | null =>
    hooks.isCancelRequested() || hooks.signal.aborted ? { kind: "cancelled" } : null;
  const networkFailure = (): DownloadAttemptResult =>
    !isOnline() ? { kind: "offline" } : { kind: "failed", error: "network", retryable: true };

  await hooks.setPreparing();
  if (cancelled()) return { kind: "cancelled" };

  const resolved = await deps.resolve(input.workspaceId, input.assetId);
  if (resolved.kind === "vault-unavailable") {
    return { kind: "failed", error: "vault-unavailable", retryable: false };
  }
  if (resolved.kind === "in-trash") {
    return { kind: "failed", error: "not-available", retryable: false };
  }
  if (resolved.kind === "already-local") {
    return { kind: "failed", error: "not-available", retryable: false };
  }
  if (resolved.kind === "not-in-cloud") {
    return { kind: "failed", error: "not-available", retryable: false };
  }
  const asset = resolved.asset;
  const vault = resolved.vault;
  if (asset.kind !== "recording" && asset.kind !== "screenshot") {
    return { kind: "failed", error: "unsupported-type", retryable: false };
  }
  if (!asset.assetId || typeof asset.sizeBytes !== "number" || asset.sizeBytes <= 0) {
    return { kind: "failed", error: "invalid-size", retryable: false };
  }
  const ext = downloadExtension(asset.contentType);
  if (!ext) return { kind: "failed", error: "unsupported-type", retryable: false };
  if (cancelled()) return { kind: "cancelled" };

  const partPath = downloadPartPath(vault, input.transferId);
  const partDir = dirname(partPath);
  try {
    const free = freeBytesOf(await statfsFn(vault.directory));
    if (free < asset.sizeBytes + DOWNLOAD_SPACE_MARGIN_BYTES) {
      return { kind: "failed", error: "disk-full", retryable: false };
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return { kind: "failed", error: "vault-unavailable", retryable: false };
    }
    return { kind: "failed", error: "unknown", retryable: false };
  }
  if (cancelled()) return { kind: "cancelled" };

  await hooks.setDownloading(asset.sizeBytes);

  try {
    await mkdir(partDir, { recursive: true });
    let renewals = 0;
    for (;;) {
      if (cancelled()) return { kind: "cancelled" };
      await rm(partPath, { force: true }).catch(() => {});
      let url: DownloadUrlResult;
      try {
        url = await deps.downloadUrl(input.assetId);
      } catch (error) {
        if (isCloudAssetsError(error)) {
          if (error.kind === "unauthorized") return { kind: "unauthorized" };
          if (error.kind === "not-available") {
            return { kind: "failed", error: "not-available", retryable: false };
          }
          if (error.kind === "network") return networkFailure();
        }
        return networkFailure();
      }
      if (cancelled()) return { kind: "cancelled" };
      let res: Response;
      try {
        res = await fetchFn(url.downloadUrl, { signal: hooks.signal });
      } catch {
        if (cancelled()) return { kind: "cancelled" };
        return networkFailure();
      }
      if (res.status === 403) {
        await res.body?.cancel().catch(() => {});
        renewals += 1;
        if (renewals > MAX_DOWNLOAD_URL_RENEWALS) return networkFailure();
        continue;
      }
      if (res.status === 401) {
        await res.body?.cancel().catch(() => {});
        return { kind: "unauthorized" };
      }
      if (res.status === 404) {
        await res.body?.cancel().catch(() => {});
        return { kind: "failed", error: "not-available", retryable: false };
      }
      if (!res.ok || !res.body) {
        await res.body?.cancel().catch(() => {});
        return networkFailure();
      }

      const handle = await open(partPath, "w");
      const hash = createHash("sha256");
      let bytes = 0;
      let lastReport = 0;
      const reader = res.body.getReader();
      try {
        for (;;) {
          if (cancelled()) {
            await reader.cancel().catch(() => {});
            return { kind: "cancelled" };
          }
          let step: ReadableStreamReadResult<Uint8Array>;
          try {
            step = await reader.read();
          } catch {
            if (cancelled()) return { kind: "cancelled" };
            return networkFailure();
          }
          if (step.done) break;
          const chunk = Buffer.from(step.value);
          bytes += chunk.length;
          hash.update(chunk);
          let written = 0;
          while (written < chunk.length) {
            const { bytesWritten } = await handle.write(chunk, written, chunk.length - written);
            if (!(bytesWritten > 0)) throw new Error("download: short write");
            written += bytesWritten;
          }
          const at = now();
          if (at - lastReport >= throttleMs) {
            lastReport = at;
            await hooks.setProgress(bytes);
          }
        }
        await handle.sync();
      } catch {
        if (cancelled()) return { kind: "cancelled" };
        return networkFailure();
      } finally {
        await handle.close().catch(() => {});
      }
      if (cancelled()) return { kind: "cancelled" };
      await hooks.setProgress(bytes);
      const digest = hash.digest("base64");
      if (bytes !== asset.sizeBytes || digest !== asset.contentSha256) {
        return { kind: "failed", error: "integrity", retryable: false };
      }
      await hooks.setVerifying();
      if (cancelled()) return { kind: "cancelled" };
      try {
        const placed = await vault.materialiseFromCloud({
          partPath,
          assetId: asset.assetId,
          title: asset.title,
          kind: asset.kind,
          ext,
          durationSeconds: asset.durationSeconds,
          derivedFromAssetId: asset.derivedFromAssetId,
          createdAt: asset.createdAt,
        });
        return { kind: "done", localId: placed.id };
      } catch {
        if (cancelled()) return { kind: "cancelled" };
        return { kind: "failed", error: "unknown", retryable: false };
      }
    }
  } finally {
    await rm(partPath, { force: true }).catch(() => {});
  }
}
