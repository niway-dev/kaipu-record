import { createHash, randomUUID } from "node:crypto";
import { createReadStream as nodeCreateReadStream } from "node:fs";
import { Readable, Transform } from "node:stream";
import { readFile as nodeReadFile, stat as nodeStat } from "node:fs/promises";
import { extname } from "node:path";
import { MAX_THUMBNAIL_BYTES, maxBytesForKind } from "@kaipu/domain/constants";
import type { CreateUploadIntent } from "@kaipu/domain/schemas";
import type { StorageUsage } from "@shared/types/cloud-storage";
import type { TransferErrorKind } from "@shared/types/cloud-transfers";
import { sha256FileBase64 } from "../../library/content-hash";
import {
  isCloudAssetsError,
  type UploadIntentResult,
  type UploadTicket,
} from "./cloud-assets-client";

export interface UploadSource {
  workspaceId: string;
  assetId: string;
  localId: string;
  kind: "recording" | "screenshot";
  title: string;
  durationSeconds: number;
  derivedFromAssetId: string | null;
  filePath: string;
  /** Null for screenshots, or a recording whose thumbnail is missing or offloaded. */
  thumbnailPath: string | null;
}

export type UploadSourceResolution =
  | { kind: "ok"; source: UploadSource }
  | { kind: "not-found" }
  | { kind: "metadata-issue" }
  | { kind: "evicted" }
  | { kind: "gif" }
  | { kind: "still-copying" }
  | { kind: "workspace-unavailable" }
  | { kind: "local-only" }
  | { kind: "file-missing" };

export interface UploadRunnerFs {
  stat(path: string): Promise<{ size: number }>;
  readFile(path: string): Promise<Buffer>;
  createReadStream(path: string): Readable;
}

export interface UploadRunnerDeps {
  resolveSource(workspaceId: string, assetId: string): Promise<UploadSourceResolution>;
  fetchUsage(): Promise<StorageUsage>;
  createIntent(input: CreateUploadIntent): Promise<UploadIntentResult>;
  confirm(assetId: string, revisionId: string): Promise<unknown>;
  fetch?: typeof fetch;
  fs?: Partial<UploadRunnerFs>;
  sha256?: (path: string) => Promise<string>;
  isOnline?: () => boolean;
  now?: () => number;
  progressThrottleMs?: number;
}

export interface UploadAttemptInput {
  transferId: string;
  workspaceId: string;
  assetId: string;
  intentKey: string | null;
  revisionId: string | null;
}

export interface UploadAttemptHooks {
  setPreparing(): void | Promise<void>;
  setIntentKey(key: string): void | Promise<void>;
  setRevisionId(revisionId: string | null): void | Promise<void>;
  setUploading(totalBytes: number): void | Promise<void>;
  setProgress(sentBytes: number): void | Promise<void>;
  setVerifying(): void | Promise<void>;
  isCancelRequested(): boolean;
  signal: AbortSignal;
}

export type UploadAttemptResult =
  | { kind: "done" }
  | { kind: "cancelled" }
  | { kind: "unauthorized" }
  | { kind: "offline" }
  | { kind: "failed"; error: TransferErrorKind; retryable: boolean; missingBytes?: number };

type PutOutcome = "ok" | "forbidden" | "not-ok" | "aborted";

const CONTENT_TYPES: Record<string, string> = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

export function contentTypeForPath(path: string): string | null {
  return CONTENT_TYPES[extname(path).toLowerCase()] ?? null;
}

function isUuid(value: string | null): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  );
}

interface PreparedThumbnail {
  bytes: Buffer;
  sizeBytes: number;
  contentSha256: string;
}

const MAX_TICKET_RENEWALS = 3;

/**
 * One upload attempt: stat → cap check → sha256 → thumbnail → storage pre-check → intent →
 * streaming PUT (+ thumbnail) → 403 renewal with the same intent key → confirm. Never writes,
 * moves or deletes the source, and keeps tickets, tokens and URLs in memory only.
 */
export async function runUploadAttempt(
  input: UploadAttemptInput,
  hooks: UploadAttemptHooks,
  deps: UploadRunnerDeps,
): Promise<UploadAttemptResult> {
  const fetchFn = deps.fetch ?? fetch;
  const statFn = deps.fs?.stat ?? nodeStat;
  const readFileFn = deps.fs?.readFile ?? nodeReadFile;
  const streamFn = deps.fs?.createReadStream ?? nodeCreateReadStream;
  const sha256Fn = deps.sha256 ?? sha256FileBase64;
  const isOnline = deps.isOnline ?? (() => true);
  const now = deps.now ?? Date.now;
  const throttleMs = deps.progressThrottleMs ?? 100;

  let intentKey = input.intentKey;
  let revisionId = input.revisionId;
  const hadRevision = revisionId !== null;

  const cancelled = (): UploadAttemptResult | null =>
    hooks.isCancelRequested() ? { kind: "cancelled" } : null;
  const networkFailure = (): UploadAttemptResult =>
    isOnline() === false
      ? { kind: "offline" }
      : { kind: "failed", error: "network", retryable: true };

  await hooks.setPreparing();

  // Q4/retry: with a persisted revision, confirm first. Only a "missing" verification needs a
  // fresh ticket, and that ticket reuses the same intent key.
  if (revisionId !== null) {
    const stop = cancelled();
    if (stop) return stop;
    await hooks.setVerifying();
    try {
      await deps.confirm(input.assetId, revisionId);
      return { kind: "done" };
    } catch (error) {
      if (isCloudAssetsError(error)) {
        if (error.kind === "unauthorized") return { kind: "unauthorized" };
        if (error.kind === "conflict" && error.reason === "missing") {
          // Fall through: prepare the source and request a fresh ticket with the same key.
        } else if (error.kind === "conflict") {
          return { kind: "failed", error: "conflict", retryable: false };
        } else if (error.kind === "not-available") {
          return { kind: "failed", error: "not-available", retryable: false };
        } else if (error.kind === "network") {
          return networkFailure();
        } else {
          return { kind: "failed", error: "conflict", retryable: false };
        }
      } else {
        return networkFailure();
      }
    }
  }

  // ── preparing: resolve the file from the asset id at the start of every attempt.
  const stopBeforePrepare = cancelled();
  if (stopBeforePrepare) return stopBeforePrepare;
  await hooks.setPreparing();
  const resolution = await deps.resolveSource(input.workspaceId, input.assetId);
  if (resolution.kind !== "ok") {
    if (resolution.kind === "local-only") {
      return { kind: "failed", error: "local-only", retryable: false };
    }
    if (resolution.kind === "workspace-unavailable") {
      return { kind: "failed", error: "workspace-unavailable", retryable: false };
    }
    if (resolution.kind === "evicted") {
      return { kind: "failed", error: "evicted", retryable: false };
    }
    if (resolution.kind === "gif") return { kind: "failed", error: "gif", retryable: false };
    if (resolution.kind === "metadata-issue") {
      return { kind: "failed", error: "metadata-issue", retryable: false };
    }
    if (resolution.kind === "still-copying") {
      return { kind: "failed", error: "still-copying", retryable: true };
    }
    return { kind: "failed", error: "file-missing", retryable: false };
  }
  const source = resolution.source;
  const stopAfterResolve = cancelled();
  if (stopAfterResolve) return stopAfterResolve;

  const contentType = contentTypeForPath(source.filePath);
  if (!contentType) {
    return { kind: "failed", error: "unsupported-type", retryable: false };
  }
  let sizeBytes: number;
  try {
    sizeBytes = (await statFn(source.filePath)).size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { kind: "failed", error: "file-missing", retryable: false };
    }
    return networkFailure();
  }
  if (sizeBytes <= 0) return { kind: "failed", error: "invalid-size", retryable: false };
  if (sizeBytes > maxBytesForKind(source.kind)) {
    return { kind: "failed", error: "file-too-large", retryable: false };
  }

  let contentSha256: string;
  try {
    contentSha256 = await sha256Fn(source.filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { kind: "failed", error: "file-missing", retryable: false };
    }
    return networkFailure();
  }
  const stopAfterHash = cancelled();
  if (stopAfterHash) return stopAfterHash;

  let thumbnail: PreparedThumbnail | null = null;
  if (source.kind === "recording" && source.thumbnailPath) {
    try {
      const info = await statFn(source.thumbnailPath);
      if (info.size > 0 && info.size <= MAX_THUMBNAIL_BYTES) {
        const bytes = await readFileFn(source.thumbnailPath);
        if (bytes.length > 0 && bytes.length <= MAX_THUMBNAIL_BYTES) {
          thumbnail = {
            bytes,
            sizeBytes: bytes.length,
            contentSha256: createHash("sha256").update(bytes).digest("base64"),
          };
        }
      }
    } catch {
      // A missing thumbnail is allowed; the upload still carries the media.
      thumbnail = null;
    }
  }

  // Pre-check against /me/storage before reserving anything. Skipped when a reservation already
  // exists (a retry confirming an earlier intent), so our own held bytes are not counted twice.
  if (!hadRevision) {
    let usage: StorageUsage;
    try {
      usage = await deps.fetchUsage();
    } catch (error) {
      if (isCloudAssetsError(error)) {
        if (error.kind === "unauthorized") return { kind: "unauthorized" };
        if (error.kind === "not-available") {
          return { kind: "failed", error: "not-available", retryable: false };
        }
      }
      return networkFailure();
    }
    if (!usage.cloudUploads) {
      return { kind: "failed", error: "not-available", retryable: false };
    }
    if (!usage.uploadsEnabled) {
      return { kind: "failed", error: "uploads-paused", retryable: false };
    }
    const needed = sizeBytes + (thumbnail?.sizeBytes ?? 0);
    if (needed > usage.availableBytes) {
      return {
        kind: "failed",
        error: "quota-exceeded",
        retryable: false,
        missingBytes: needed - usage.availableBytes,
      };
    }
  }

  const payload = (key: string): CreateUploadIntent => ({
    assetId: source.assetId,
    intentKey: key,
    kind: source.kind,
    title: source.title.trim().slice(0, 500) || source.localId,
    contentType,
    sizeBytes,
    contentSha256,
    durationSeconds: Math.max(0, Math.floor(source.durationSeconds || 0)),
    derivedFromAssetId: isUuid(source.derivedFromAssetId) ? source.derivedFromAssetId : null,
    thumbnail: thumbnail
      ? { sizeBytes: thumbnail.sizeBytes, contentSha256: thumbnail.contentSha256 }
      : null,
  });

  const mapIntentError = (error: unknown): UploadAttemptResult => {
    if (isCloudAssetsError(error)) {
      switch (error.kind) {
        case "unauthorized":
          return { kind: "unauthorized" };
        case "quota-exceeded":
          return {
            kind: "failed",
            error: "quota-exceeded",
            retryable: false,
            missingBytes: error.missingBytes,
          };
        case "uploads-paused":
          return { kind: "failed", error: "uploads-paused", retryable: false };
        case "not-available":
          return { kind: "failed", error: "not-available", retryable: false };
        case "conflict":
          return { kind: "failed", error: "conflict", retryable: false };
        case "file-too-large":
          return { kind: "failed", error: "file-too-large", retryable: false };
        case "too-many-pending":
          return { kind: "failed", error: "too-many-pending", retryable: true };
        case "unsupported-type":
          return { kind: "failed", error: "unsupported-type", retryable: false };
        case "intent-expired":
          return { kind: "failed", error: "intent-expired", retryable: false };
        case "network":
          return networkFailure();
      }
    }
    return networkFailure();
  };

  type TicketResult =
    | { kind: "ticket"; ticket: UploadTicket }
    | { kind: "ready" }
    | { kind: "result"; result: UploadAttemptResult };

  const ensureTicket = async (): Promise<TicketResult> => {
    let expiredRetried = false;
    for (;;) {
      const stop = cancelled();
      if (stop) return { kind: "result", result: stop };
      if (!intentKey) {
        intentKey = randomUUID();
        await hooks.setIntentKey(intentKey);
      }
      const key = intentKey;
      let res: UploadIntentResult;
      try {
        res = await deps.createIntent(payload(key));
      } catch (error) {
        if (isCloudAssetsError(error) && error.kind === "intent-expired" && !expiredRetried) {
          expiredRetried = true;
          intentKey = randomUUID();
          revisionId = null;
          await hooks.setIntentKey(intentKey);
          await hooks.setRevisionId(null);
          continue;
        }
        return { kind: "result", result: mapIntentError(error) };
      }
      if (res.status === "ready") return { kind: "ready" };
      if (res.status !== "reserved" || !res.ticket) {
        return { kind: "result", result: { kind: "failed", error: "unknown", retryable: false } };
      }
      if (revisionId !== res.revisionId) {
        revisionId = res.revisionId;
        await hooks.setRevisionId(revisionId);
      }
      return { kind: "ticket", ticket: res.ticket };
    }
  };

  let ticketResult = await ensureTicket();
  if (ticketResult.kind === "ready") return { kind: "done" };
  if (ticketResult.kind === "result") return ticketResult.result;
  let ticket = ticketResult.ticket;

  const stopBeforeUpload = cancelled();
  if (stopBeforeUpload) return stopBeforeUpload;
  const totalBytes = sizeBytes + (thumbnail?.sizeBytes ?? 0);
  await hooks.setUploading(totalBytes);
  let sent = 0;
  let lastReported = 0;

  const putMedia = async (ticketToUse: UploadTicket): Promise<PutOutcome> => {
    sent = 0;
    const sourceStream = streamFn(source.filePath);
    const counter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        sent += chunk.length;
        const at = now();
        if (at - lastReported >= throttleMs) {
          lastReported = at;
          void hooks.setProgress(sent);
        }
        callback(null, chunk);
      },
    });
    sourceStream.on("error", (error) => counter.destroy(error));
    sourceStream.pipe(counter);
    const body = Readable.toWeb(counter) as unknown as BodyInit;
    let res: Response;
    try {
      res = await fetchFn(ticketToUse.url, {
        method: "PUT",
        headers: ticketToUse.headers,
        body,
        duplex: "half",
        signal: hooks.signal,
      } as RequestInit & { duplex: "half" });
    } catch (error) {
      sourceStream.destroy();
      if (hooks.isCancelRequested() || (error as Error).name === "AbortError") return "aborted";
      return "not-ok";
    }
    await res.arrayBuffer().catch(() => undefined);
    if (res.status === 403) return "forbidden";
    if (!res.ok) return "not-ok";
    return "ok";
  };

  const putThumbnail = async (
    ticketToUse: UploadTicket,
    thumb: PreparedThumbnail,
  ): Promise<PutOutcome> => {
    if (!ticketToUse.thumbnail) return "not-ok";
    let res: Response;
    try {
      res = await fetchFn(ticketToUse.thumbnail.url, {
        method: "PUT",
        headers: ticketToUse.thumbnail.headers,
        body: new Uint8Array(thumb.bytes),
        signal: hooks.signal,
      });
    } catch (error) {
      if (hooks.isCancelRequested() || (error as Error).name === "AbortError") return "aborted";
      return "not-ok";
    }
    await res.arrayBuffer().catch(() => undefined);
    if (res.status === 403) return "forbidden";
    if (!res.ok) return "not-ok";
    return "ok";
  };

  let mediaDone = false;
  let thumbnailDone = thumbnail === null;
  let renewals = 0;

  const renew = async (
    previousRevision: string | null,
  ): Promise<{ ticket: UploadTicket } | { result: UploadAttemptResult } | { ready: true }> => {
    if (renewals >= MAX_TICKET_RENEWALS) {
      return { result: networkFailure() };
    }
    renewals += 1;
    // Same intent key: the server resumes the reservation and hands out fresh tickets.
    const next = await ensureTicket();
    if (next.kind === "ready") return { ready: true };
    if (next.kind === "result") return { result: next.result };
    ticket = next.ticket;
    if (revisionId !== previousRevision) {
      // A new intent key/revision: nothing of the old PUT belongs to it.
      mediaDone = false;
      thumbnailDone = thumbnail === null;
      sent = 0;
    }
    return { ticket };
  };

  while (!mediaDone || !thumbnailDone) {
    const stop = cancelled();
    if (stop) return stop;
    if (!mediaDone) {
      const outcome = await putMedia(ticket);
      if (outcome === "aborted") return cancelled() ?? networkFailure();
      if (outcome === "forbidden") {
        const renewed = await renew(revisionId);
        if ("ready" in renewed) return { kind: "done" };
        if ("result" in renewed) return renewed.result;
        continue;
      }
      if (outcome === "not-ok") return networkFailure();
      mediaDone = true;
      sent = sizeBytes;
      await hooks.setProgress(sent);
      const stopAfterMedia = cancelled();
      if (stopAfterMedia) return stopAfterMedia;
    }
    if (!thumbnailDone && thumbnail) {
      const outcome = await putThumbnail(ticket, thumbnail);
      if (outcome === "aborted") return cancelled() ?? networkFailure();
      if (outcome === "forbidden") {
        const previous = revisionId;
        const renewed = await renew(previous);
        if ("ready" in renewed) return { kind: "done" };
        if ("result" in renewed) return renewed.result;
        continue;
      }
      if (outcome === "not-ok") return networkFailure();
      thumbnailDone = true;
      sent = totalBytes;
      await hooks.setProgress(sent);
    }
  }

  const stopBeforeConfirm = cancelled();
  if (stopBeforeConfirm) return stopBeforeConfirm;
  if (!revisionId) {
    return { kind: "failed", error: "unknown", retryable: false };
  }
  await hooks.setVerifying();
  try {
    await deps.confirm(input.assetId, revisionId);
    return { kind: "done" };
  } catch (error) {
    if (isCloudAssetsError(error)) {
      if (error.kind === "unauthorized") return { kind: "unauthorized" };
      if (error.kind === "conflict") {
        return error.reason === "missing"
          ? { kind: "failed", error: "conflict", retryable: true }
          : { kind: "failed", error: "conflict", retryable: false };
      }
      if (error.kind === "not-available") {
        return { kind: "failed", error: "not-available", retryable: false };
      }
      if (error.kind === "network") return networkFailure();
      return { kind: "failed", error: "conflict", retryable: false };
    }
    return networkFailure();
  }
}
