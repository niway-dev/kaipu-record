import { createHash } from "node:crypto";
import { mkdir, open, rm, statfs as nodeStatfs } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { CloudCatalogEntry } from "@shared/types/library-item";
import type { TransferErrorKind } from "@shared/types/cloud-transfers";
import {
  CloudAssetAlreadyLocalError,
  type MaterialiseCloudInput,
} from "../../library/library-vault";
import {
  isCloudAssetsError,
  type DownloadUrlResult,
  type WireAssetSummary,
} from "./cloud-assets-client";
import {
  DEFAULT_UPLOAD_RESPONSE_TIMEOUT_MS,
  DEFAULT_UPLOAD_STALL_TIMEOUT_MS,
  type UploadRunnerTimers,
} from "./upload-runner";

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
  | { kind: "trashed"; entryId: string; restorable: boolean }
  | { kind: "no-vault" };

export type DownloadResolution =
  | { kind: "ok"; asset: DownloadAsset; vault: DownloadVault }
  | { kind: "vault-unavailable" }
  | { kind: "not-in-cloud" }
  | { kind: "already-local" }
  | { kind: "in-trash"; entryId: string; restorable: boolean };

export interface DownloadSourcePort {
  catalogEntry(userId: string, assetId: string): Promise<DownloadAsset | null>;
  location(workspaceId: string, assetId: string): Promise<DownloadLocation>;
  resolve(workspaceId: string, userId: string, assetId: string): Promise<DownloadResolution>;
  cleanupPart(workspaceId: string, transferId: string): Promise<void>;
}

export interface DownloadRunnerFs {
  statfs(path: string): Promise<{ bavail: number | bigint; bsize: number | bigint }>;
  open?: typeof open;
}

export interface DownloadRunnerDeps {
  resolve(workspaceId: string, assetId: string): Promise<DownloadResolution>;
  downloadUrl(assetId: string): Promise<DownloadUrlResult>;
  fetch?: typeof fetch;
  fs?: Partial<DownloadRunnerFs>;
  isOnline?: () => boolean;
  now?: () => number;
  progressThrottleMs?: number;
  stallTimeoutMs?: number;
  responseTimeoutMs?: number;
  timers?: UploadRunnerTimers;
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

export const DOWNLOAD_SPACE_MARGIN_BYTES = 50 * 1024 * 1024;
export const MAX_DOWNLOAD_URL_RENEWALS = 3;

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

interface ExpectedAsset {
  assetId: string;
  kind: "recording" | "screenshot";
  title: string;
  contentType: string;
  sizeBytes: number;
  contentSha256: string;
  durationSeconds: number;
  derivedFromAssetId: string | null;
  createdAt: number;
}

function expectedFromWire(wire: WireAssetSummary, catalog: DownloadAsset): ExpectedAsset | null {
  if (wire.assetId !== catalog.assetId) return null;
  if (wire.kind !== "recording" && wire.kind !== "screenshot") return null;
  if (typeof wire.sizeBytes !== "number" || wire.sizeBytes <= 0) return null;
  if (typeof wire.contentSha256 !== "string" || wire.contentSha256.length === 0) return null;
  if (typeof wire.contentType !== "string" || wire.contentType.length === 0) return null;
  const createdAt =
    typeof wire.createdAt === "number" ? wire.createdAt : Date.parse(String(wire.createdAt));
  return {
    assetId: wire.assetId,
    kind: wire.kind,
    title: wire.title || catalog.title,
    contentType: wire.contentType,
    sizeBytes: wire.sizeBytes,
    contentSha256: wire.contentSha256,
    durationSeconds: Number.isFinite(wire.durationSeconds) ? wire.durationSeconds : 0,
    derivedFromAssetId: wire.derivedFromAssetId,
    createdAt: Number.isFinite(createdAt) ? createdAt : catalog.createdAt,
  };
}

function diskFullResult(error: unknown): DownloadAttemptResult | null {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "ENOSPC" || code === "EDQUOT"
    ? { kind: "failed", error: "disk-full", retryable: false }
    : null;
}

export async function runDownloadAttempt(
  input: DownloadAttemptInput,
  hooks: DownloadAttemptHooks,
  deps: DownloadRunnerDeps,
): Promise<DownloadAttemptResult> {
  const fetchFn = deps.fetch ?? fetch;
  const statfsFn = deps.fs?.statfs ?? nodeStatfs;
  const openFn = deps.fs?.open ?? open;
  const isOnline = deps.isOnline ?? (() => true);
  const now = deps.now ?? Date.now;
  const throttleMs = deps.progressThrottleMs ?? 100;
  const stallTimeoutMs = deps.stallTimeoutMs ?? DEFAULT_UPLOAD_STALL_TIMEOUT_MS;
  const responseTimeoutMs = deps.responseTimeoutMs ?? DEFAULT_UPLOAD_RESPONSE_TIMEOUT_MS;
  const timers: UploadRunnerTimers = deps.timers ?? {
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  };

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
  if (
    resolved.kind === "in-trash" ||
    resolved.kind === "already-local" ||
    resolved.kind === "not-in-cloud"
  ) {
    return { kind: "failed", error: "not-available", retryable: false };
  }
  const catalog = resolved.asset;
  const vault = resolved.vault;
  if (catalog.kind !== "recording" && catalog.kind !== "screenshot") {
    return { kind: "failed", error: "unsupported-type", retryable: false };
  }
  if (!catalog.assetId || typeof catalog.sizeBytes !== "number" || catalog.sizeBytes <= 0) {
    return { kind: "failed", error: "invalid-size", retryable: false };
  }
  if (!downloadExtension(catalog.contentType)) {
    return { kind: "failed", error: "unsupported-type", retryable: false };
  }
  if (cancelled()) return { kind: "cancelled" };

  const partPath = downloadPartPath(vault, input.transferId);
  const partDir = dirname(partPath);
  try {
    const free = freeBytesOf(await statfsFn(vault.directory));
    if (free < catalog.sizeBytes + DOWNLOAD_SPACE_MARGIN_BYTES) {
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

  await hooks.setDownloading(catalog.sizeBytes);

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
      const expected = expectedFromWire(url.asset, catalog);
      if (!expected) return { kind: "failed", error: "not-available", retryable: false };
      const ext = downloadExtension(expected.contentType);
      if (!ext) return { kind: "failed", error: "unsupported-type", retryable: false };
      if (expected.sizeBytes !== catalog.sizeBytes) {
        try {
          const free = freeBytesOf(await statfsFn(vault.directory));
          if (free < expected.sizeBytes + DOWNLOAD_SPACE_MARGIN_BYTES) {
            return { kind: "failed", error: "disk-full", retryable: false };
          }
        } catch (error) {
          const disk = diskFullResult(error);
          if (disk) return disk;
          const code = (error as NodeJS.ErrnoException | null)?.code;
          if (code === "ENOENT" || code === "ENOTDIR") {
            return { kind: "failed", error: "vault-unavailable", retryable: false };
          }
          return { kind: "failed", error: "unknown", retryable: false };
        }
        await hooks.setDownloading(expected.sizeBytes);
      }
      if (cancelled()) return { kind: "cancelled" };

      const controller = new AbortController();
      const onParentAbort = (): void => controller.abort();
      if (hooks.signal.aborted) controller.abort();
      else hooks.signal.addEventListener("abort", onParentAbort, { once: true });
      let timedOut = false;
      let timer: unknown = null;
      const clearTimer = (): void => {
        if (timer !== null) {
          timers.clearTimeout(timer);
          timer = null;
        }
      };
      const arm = (ms: number): void => {
        clearTimer();
        timer = timers.setTimeout(() => {
          timer = null;
          timedOut = true;
          controller.abort();
        }, ms);
      };
      try {
        arm(responseTimeoutMs);
        let res: Response;
        try {
          res = await fetchFn(url.downloadUrl, { signal: controller.signal });
        } catch {
          if (cancelled()) return { kind: "cancelled" };
          return networkFailure();
        }
        clearTimer();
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

        const handle = await openFn(partPath, "w");
        const hash = createHash("sha256");
        let bytes = 0;
        let lastReport = 0;
        const reader = res.body.getReader();
        const cancelReader = (): void => {
          void reader.cancel().catch(() => {});
        };
        if (controller.signal.aborted) cancelReader();
        else controller.signal.addEventListener("abort", cancelReader, { once: true });
        try {
          for (;;) {
            if (cancelled()) {
              cancelReader();
              return { kind: "cancelled" };
            }
            arm(stallTimeoutMs);
            let step: ReadableStreamReadResult<Uint8Array>;
            try {
              step = await reader.read();
            } catch (error) {
              const disk = diskFullResult(error);
              if (disk) return disk;
              if (cancelled()) return { kind: "cancelled" };
              return networkFailure();
            }
            clearTimer();
            if (timedOut) return networkFailure();
            if (step.done) break;
            const chunk = Buffer.from(step.value);
            if (bytes + chunk.length > expected.sizeBytes) {
              cancelReader();
              return { kind: "failed", error: "integrity", retryable: false };
            }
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
        } catch (error) {
          const disk = diskFullResult(error);
          if (disk) return disk;
          if (cancelled()) return { kind: "cancelled" };
          return networkFailure();
        } finally {
          clearTimer();
          controller.signal.removeEventListener("abort", cancelReader);
          await handle.close().catch(() => {});
        }
        if (cancelled()) return { kind: "cancelled" };
        await hooks.setProgress(bytes);
        const digest = hash.digest("base64");
        if (bytes !== expected.sizeBytes || digest !== expected.contentSha256) {
          return { kind: "failed", error: "integrity", retryable: false };
        }
        await hooks.setVerifying();
        if (cancelled()) return { kind: "cancelled" };
        try {
          const placed = await vault.materialiseFromCloud({
            partPath,
            assetId: expected.assetId,
            title: expected.title,
            kind: expected.kind,
            ext,
            durationSeconds: expected.durationSeconds,
            derivedFromAssetId: expected.derivedFromAssetId,
            createdAt: expected.createdAt,
          });
          return { kind: "done", localId: placed.id };
        } catch (error) {
          if (cancelled()) return { kind: "cancelled" };
          if (error instanceof CloudAssetAlreadyLocalError) {
            return { kind: "failed", error: "not-available", retryable: false };
          }
          return { kind: "failed", error: "unknown", retryable: false };
        }
      } finally {
        clearTimer();
        hooks.signal.removeEventListener("abort", onParentAbort);
      }
    }
  } catch (error) {
    const disk = diskFullResult(error);
    if (disk) return disk;
    if (cancelled()) return { kind: "cancelled" };
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return { kind: "failed", error: "vault-unavailable", retryable: false };
    }
    return { kind: "failed", error: "unknown", retryable: false };
  } finally {
    await rm(partPath, { force: true }).catch(() => {});
  }
}
