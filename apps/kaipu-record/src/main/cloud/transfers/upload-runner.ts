// Rationale and contracts: features/cloud-transfers.md
import { createHash, randomUUID } from "node:crypto";
import { createReadStream as nodeCreateReadStream } from "node:fs";
import { Readable, Transform } from "node:stream";
import { readFile as nodeReadFile, stat as nodeStat } from "node:fs/promises";
import { extname } from "node:path";
import { MAX_THUMBNAIL_BYTES, maxBytesForKind } from "@kaipu/domain/constants";
import { fitsIn } from "@kaipu/domain/capacity";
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

export interface UploadRunnerTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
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
  stallTimeoutMs?: number;
  responseTimeoutMs?: number;
  timers?: UploadRunnerTimers;
}

export interface UploadAttemptInput {
  transferId: string;
  workspaceId: string;
  assetId: string;
  intentKey: string | null;
  revisionId: string | null;
  cloudAssetOrigin?: "new" | "existing" | null;
}

export interface UploadAttemptHooks {
  setPreparing(): void | Promise<void>;
  setIntentKey(key: string): void | Promise<void>;
  setRevisionId(revisionId: string | null): void | Promise<void>;
  setCloudAssetOrigin?(origin: "new" | "existing"): void | Promise<void>;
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

type PutOutcome = "ok" | "forbidden" | "not-ok" | "aborted" | "stalled";

export const DEFAULT_UPLOAD_STALL_TIMEOUT_MS = 30_000;
export const DEFAULT_UPLOAD_RESPONSE_TIMEOUT_MS = 120_000;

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
  const stallTimeoutMs = deps.stallTimeoutMs ?? DEFAULT_UPLOAD_STALL_TIMEOUT_MS;
  const responseTimeoutMs = deps.responseTimeoutMs ?? DEFAULT_UPLOAD_RESPONSE_TIMEOUT_MS;
  const timers: UploadRunnerTimers = deps.timers ?? {
    setTimeout: (callback, ms) => setTimeout(callback, ms),
    clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  };

  const createPutWatchdog = () => {
    const controller = new AbortController();
    let timer: unknown = null;
    let stalled = false;
    let stopped = false;
    const clear = (): void => {
      if (timer === null) return;
      timers.clearTimeout(timer);
      timer = null;
    };
    const arm = (ms: number): void => {
      clear();
      if (stopped) return;
      timer = timers.setTimeout(() => {
        timer = null;
        if (stopped) return;
        stalled = true;
        controller.abort();
      }, ms);
    };
    const onParentAbort = (): void => controller.abort();
    if (hooks.signal.aborted) controller.abort();
    else hooks.signal.addEventListener("abort", onParentAbort, { once: true });
    return {
      signal: controller.signal,
      isStalled: () => stalled,
      arm,
      stop: () => {
        stopped = true;
        clear();
        hooks.signal.removeEventListener("abort", onParentAbort);
      },
    };
  };

  let intentKey = input.intentKey;
  let intentKeyDurable = false;
  let revisionId = input.revisionId;
  let hasReservation = revisionId !== null;
  let mediaAlreadyReady = false;
  let cloudAssetOrigin = input.cloudAssetOrigin ?? null;

  const noteCloudAssetOrigin = async (res: UploadIntentResult): Promise<void> => {
    let next: "new" | "existing";
    if (cloudAssetOrigin === "existing") next = "existing";
    else if (res.status === "reserved") {
      next = res.asset.currentRevisionId === null ? "new" : "existing";
    } else next = cloudAssetOrigin ?? "existing";
    if (next === cloudAssetOrigin) return;
    cloudAssetOrigin = next;
    await hooks.setCloudAssetOrigin?.(next);
  };

  const commitIntentKey = async (key: string): Promise<void> => {
    intentKey = key;
    await hooks.setIntentKey(key);
    intentKeyDurable = true;
  };

  const cancelled = (): UploadAttemptResult | null =>
    hooks.isCancelRequested() ? { kind: "cancelled" } : null;
  const networkFailure = (): UploadAttemptResult =>
    isOnline() === false
      ? { kind: "offline" }
      : { kind: "failed", error: "network", retryable: true };

  await hooks.setPreparing();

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
        } else if (error.kind === "conflict" && error.reason === "thumbnail") {
          mediaAlreadyReady = true;
        } else if (error.kind === "conflict") {
          return { kind: "failed", error: "conflict", retryable: false };
        } else if (error.kind === "not-available") {
          revisionId = null;
          hasReservation = false;
          await hooks.setRevisionId(null);
          await commitIntentKey(randomUUID());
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

  const stopBeforePrepare = cancelled();
  if (stopBeforePrepare) return stopBeforePrepare;
  await hooks.setPreparing();
  const resolution = await deps.resolveSource(input.workspaceId, input.assetId);
  if (resolution.kind !== "ok") {
    if (resolution.kind === "local-only") {
      return { kind: "failed", error: "local-only", retryable: false };
    }
    if (resolution.kind === "workspace-unavailable") {
      return { kind: "failed", error: "workspace-unavailable", retryable: true };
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
      thumbnail = null;
    }
  }

  if (!hasReservation) {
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
    const { availableBytes } = usage;
    if (availableBytes !== null && !fitsIn(needed, availableBytes)) {
      return {
        kind: "failed",
        error: "quota-exceeded",
        retryable: false,
        missingBytes: needed - availableBytes,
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
        mediaAlreadyReady = false;
        intentKeyDurable = false;
      }
      if (!intentKeyDurable) {
        await hooks.setIntentKey(intentKey);
        intentKeyDurable = true;
      }
      const key = intentKey;
      let res: UploadIntentResult;
      try {
        res = await deps.createIntent(payload(key));
      } catch (error) {
        if (isCloudAssetsError(error) && error.kind === "intent-expired" && !expiredRetried) {
          expiredRetried = true;
          revisionId = null;
          mediaAlreadyReady = false;
          intentKeyDurable = false;
          await hooks.setRevisionId(null);
          await commitIntentKey(randomUUID());
          continue;
        }
        return { kind: "result", result: mapIntentError(error) };
      }
      await noteCloudAssetOrigin(res);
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

  const totalBytes = sizeBytes + (thumbnail?.sizeBytes ?? 0);
  let sent = 0;
  let lastReported = 0;
  let renewals = 0;

  const putMedia = async (ticketToUse: UploadTicket): Promise<PutOutcome> => {
    sent = 0;
    const sourceStream = streamFn(source.filePath);
    const watchdog = createPutWatchdog();
    const counter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        sent += chunk.length;
        watchdog.arm(stallTimeoutMs);
        const at = now();
        if (at - lastReported >= throttleMs) {
          lastReported = at;
          void hooks.setProgress(sent);
        }
        callback(null, chunk);
      },
      flush(callback) {
        watchdog.arm(responseTimeoutMs);
        callback();
      },
    });
    try {
      sourceStream.on("error", (error) => counter.destroy(error));
      sourceStream.pipe(counter);
      const body = Readable.toWeb(counter) as unknown as BodyInit;
      let res: Response;
      try {
        watchdog.arm(stallTimeoutMs);
        res = await fetchFn(ticketToUse.url, {
          method: "PUT",
          headers: ticketToUse.headers,
          body,
          duplex: "half",
          signal: watchdog.signal,
        } as RequestInit & { duplex: "half" });
        await res.arrayBuffer().catch(() => undefined);
      } catch (error) {
        if (hooks.isCancelRequested()) return "aborted";
        if (watchdog.isStalled()) return "stalled";
        if ((error as Error).name === "AbortError") return "aborted";
        return "not-ok";
      }
      if (res.status === 403) return "forbidden";
      if (!res.ok) return "not-ok";
      return "ok";
    } finally {
      watchdog.stop();
      sourceStream.destroy();
      counter.destroy();
    }
  };

  const putThumbnail = async (
    ticketToUse: UploadTicket,
    thumb: PreparedThumbnail,
  ): Promise<PutOutcome> => {
    if (!ticketToUse.thumbnail) return "not-ok";
    const watchdog = createPutWatchdog();
    try {
      let res: Response;
      try {
        watchdog.arm(responseTimeoutMs);
        res = await fetchFn(ticketToUse.thumbnail.url, {
          method: "PUT",
          headers: ticketToUse.thumbnail.headers,
          body: new Uint8Array(thumb.bytes),
          signal: watchdog.signal,
        });
        await res.arrayBuffer().catch(() => undefined);
      } catch (error) {
        if (hooks.isCancelRequested()) return "aborted";
        if (watchdog.isStalled()) return "stalled";
        if ((error as Error).name === "AbortError") return "aborted";
        return "not-ok";
      }
      if (res.status === 403) return "forbidden";
      if (!res.ok) return "not-ok";
      return "ok";
    } finally {
      watchdog.stop();
    }
  };

  for (let cycle = 0; ; cycle += 1) {
    const ticketResult = await ensureTicket();
    if (ticketResult.kind === "ready") return { kind: "done" };
    if (ticketResult.kind === "result") return ticketResult.result;
    let ticket = ticketResult.ticket;

    const stopBeforeUpload = cancelled();
    if (stopBeforeUpload) return stopBeforeUpload;
    await hooks.setUploading(totalBytes);
    sent = 0;
    lastReported = 0;
    let mediaDone = mediaAlreadyReady;
    let thumbnailDone = thumbnail === null;
    let restartNewIntent = false;

    const renewTicket = async (): Promise<
      | { ticket: UploadTicket; revisionChanged: boolean }
      | { ready: true }
      | { result: UploadAttemptResult }
    > => {
      if (renewals >= MAX_TICKET_RENEWALS) return { result: networkFailure() };
      renewals += 1;
      const previous = revisionId;
      const next = await ensureTicket();
      if (next.kind === "ready") return { ready: true };
      if (next.kind === "result") return { result: next.result };
      return { ticket: next.ticket, revisionChanged: revisionId !== previous };
    };

    while (true) {
      while (!mediaDone || !thumbnailDone) {
        const stop = cancelled();
        if (stop) return stop;
        if (!mediaDone) {
          const outcome = await putMedia(ticket);
          if (outcome === "aborted") return cancelled() ?? networkFailure();
          if (outcome === "stalled") {
            return { kind: "failed", error: "network", retryable: true };
          }
          if (outcome === "forbidden") {
            const renewed = await renewTicket();
            if ("ready" in renewed) return { kind: "done" };
            if ("result" in renewed) return renewed.result;
            ticket = renewed.ticket;
            if (renewed.revisionChanged) {
              mediaDone = false;
              thumbnailDone = thumbnail === null;
              sent = 0;
            }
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
          if (outcome === "stalled") {
            return { kind: "failed", error: "network", retryable: true };
          }
          if (outcome === "forbidden") {
            const renewed = await renewTicket();
            if ("ready" in renewed) return { kind: "done" };
            if ("result" in renewed) return renewed.result;
            ticket = renewed.ticket;
            if (renewed.revisionChanged) {
              mediaDone = false;
              thumbnailDone = false;
              sent = 0;
            }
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
          if (error.kind === "conflict" && error.reason === "thumbnail" && thumbnail) {
            const renewed = await renewTicket();
            if ("ready" in renewed) return { kind: "done" };
            if ("result" in renewed) return renewed.result;
            ticket = renewed.ticket;
            if (renewed.revisionChanged) {
              mediaDone = false;
              thumbnailDone = false;
              sent = 0;
            } else {
              mediaDone = true;
              thumbnailDone = false;
            }
            continue;
          }
          if (error.kind === "conflict") {
            return error.reason === "missing"
              ? { kind: "failed", error: "conflict", retryable: true }
              : { kind: "failed", error: "conflict", retryable: false };
          }
          if (error.kind === "not-available") {
            if (cycle === 0) {
              revisionId = null;
              hasReservation = false;
              await hooks.setRevisionId(null);
              await commitIntentKey(randomUUID());
              mediaAlreadyReady = false;
              restartNewIntent = true;
              break;
            }
            return { kind: "failed", error: "not-available", retryable: false };
          }
          if (error.kind === "network") return networkFailure();
          return { kind: "failed", error: "conflict", retryable: false };
        }
        return networkFailure();
      }
    }
    if (restartNewIntent) continue;
  }
}
