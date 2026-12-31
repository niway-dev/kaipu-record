// Rationale and contracts: features/cloud-transfers.md
import type { CreateUploadIntent } from "@kaipu/domain/schemas";
import type { CloudClientConfig } from "../catalog-client";

export type CloudAssetsError =
  | { kind: "unauthorized" }
  | { kind: "forbidden" }
  | { kind: "not-available" }
  | { kind: "quota-exceeded"; missingBytes: number }
  | { kind: "uploads-paused" }
  | { kind: "intent-expired" }
  | { kind: "conflict"; reason?: string }
  | { kind: "file-too-large"; limitBytes?: number }
  | { kind: "too-many-pending" }
  | { kind: "unsupported-type" }
  | { kind: "network" };

export interface WireAssetSummary {
  assetId: string;
  kind: "recording" | "screenshot";
  title: string;
  currentRevisionId: string | null;
  contentType: string | null;
  sizeBytes: number | null;
  contentSha256: string | null;
  durationSeconds: number;
  hasThumbnail: boolean;
  derivedFromAssetId: string | null;
  autoUploadExcluded: boolean;
  createdAt: string | number;
  updatedAt: string | number;
}

export interface UploadTicket {
  url: string;
  headers: Record<string, string>;
  expiresAt: number;
  thumbnail: { url: string; headers: Record<string, string> } | null;
}

export interface UploadIntentResult {
  asset: WireAssetSummary;
  revisionId: string;
  status: "reserved" | "ready";
  ticket: UploadTicket | null;
}

export interface DownloadUrlResult {
  asset: WireAssetSummary;
  downloadUrl: string;
  expiresAt: number;
}

function errorKind(error: unknown): unknown {
  return error && typeof error === "object" ? (error as { kind?: unknown }).kind : undefined;
}

export function isCloudAssetsError(error: unknown): error is CloudAssetsError {
  return typeof errorKind(error) === "string";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function headerRecord(value: unknown): Record<string, string> | null {
  if (!isRecord(value)) return null;
  const entries = Object.entries(value);
  if (!entries.every(([, v]) => typeof v === "string")) return null;
  return Object.fromEntries(entries) as Record<string, string>;
}

const TIMEOUT_MS = 15_000;

function authHeaders(token: string, withBody: boolean): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    ...(withBody ? { "Content-Type": "application/json" } : {}),
  };
}

async function errorFromResponse(res: Response): Promise<CloudAssetsError> {
  let body: Record<string, unknown> = {};
  try {
    const parsed: unknown = await res.json();
    if (isRecord(parsed)) body = parsed;
  } catch {}
  const data = isRecord(body["data"]) ? body["data"] : {};
  const kind = typeof data["kind"] === "string" ? data["kind"] : "";
  if (kind === "intent-expired") return { kind: "intent-expired" };
  if (kind === "asset-conflict") return { kind: "conflict", reason: "asset-conflict" };
  if (res.status === 401) return { kind: "unauthorized" };
  if (res.status === 404) return { kind: "not-available" };
  if (res.status === 503) return { kind: "uploads-paused" };
  if (res.status === 429) return { kind: "too-many-pending" };
  if (res.status === 413) {
    if (data["kind"] === "quota-exceeded" && typeof data["missingBytes"] === "number") {
      return { kind: "quota-exceeded", missingBytes: data["missingBytes"] };
    }
    if (data["kind"] === "file-too-large") {
      const limitBytes = data["limitBytes"];
      return typeof limitBytes === "number"
        ? { kind: "file-too-large", limitBytes }
        : { kind: "file-too-large" };
    }
    return { kind: "conflict", reason: "payload-too-large" };
  }
  if (res.status === 409) {
    const reason = typeof data["reason"] === "string" ? data["reason"] : undefined;
    return reason ? { kind: "conflict", reason } : { kind: "conflict" };
  }
  if (res.status === 403) return { kind: "not-available" };
  if (res.status === 400) {
    return kind === "unsupported-type" || kind === "unsupported-content-type"
      ? { kind: "unsupported-type" }
      : { kind: "conflict", reason: "bad-request" };
  }
  return { kind: "network" };
}

async function requestJson(
  config: CloudClientConfig,
  token: string,
  method: "GET" | "POST" | "DELETE",
  path: string,
  body?: unknown,
): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(`${config.serverUrl}/api/v1${path}`, {
      method,
      headers: authHeaders(token, body !== undefined),
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw { kind: "network" } satisfies CloudAssetsError;
  }
  if (!res.ok) throw await errorFromResponse(res);
  try {
    const json = (await res.json()) as { data?: unknown; error?: { message?: string } | null };
    if (!json || json.data === undefined || json.data === null) {
      throw new Error(json?.error?.message ?? "cloud assets: response had no data");
    }
    return json.data;
  } catch (error) {
    if (isCloudAssetsError(error)) throw error;
    throw { kind: "network" } satisfies CloudAssetsError;
  }
}

function parseTicket(value: unknown): UploadTicket | null {
  if (!isRecord(value)) return null;
  const url = value["url"];
  const headers = headerRecord(value["headers"]);
  if (typeof url !== "string" || !headers) return null;
  const rawExpiry = value["expiresAt"];
  const expiresAt =
    typeof rawExpiry === "number"
      ? rawExpiry
      : typeof rawExpiry === "string"
        ? Date.parse(rawExpiry)
        : 0;
  let thumbnail: UploadTicket["thumbnail"] = null;
  const rawThumb = value["thumbnail"];
  if (isRecord(rawThumb)) {
    const thumbUrl = rawThumb["url"];
    const thumbHeaders = headerRecord(rawThumb["headers"]);
    if (typeof thumbUrl === "string" && thumbHeaders) {
      thumbnail = { url: thumbUrl, headers: thumbHeaders };
    }
  }
  return { url, headers, expiresAt: Number.isNaN(expiresAt) ? 0 : expiresAt, thumbnail };
}

function parseAsset(value: unknown): WireAssetSummary | null {
  if (!isRecord(value)) return null;
  const assetId = value["assetId"];
  const kind = value["kind"];
  const title = value["title"];
  if (
    typeof assetId !== "string" ||
    (kind !== "recording" && kind !== "screenshot") ||
    typeof title !== "string"
  ) {
    return null;
  }
  return value as unknown as WireAssetSummary;
}

export async function createUploadIntent(
  config: CloudClientConfig,
  token: string,
  input: CreateUploadIntent,
): Promise<UploadIntentResult> {
  const data = await requestJson(config, token, "POST", "/assets/upload-intents", input);
  if (!isRecord(data)) throw new Error("upload intent returned an invalid body");
  const asset = parseAsset(data["asset"]);
  const revisionId = data["revisionId"];
  const status = data["status"];
  if (!asset || typeof revisionId !== "string" || (status !== "reserved" && status !== "ready")) {
    throw new Error("upload intent returned an invalid body");
  }
  const ticket = status === "ready" ? null : parseTicket(data["ticket"]);
  if (status === "reserved" && !ticket) throw new Error("upload intent returned no ticket");
  return { asset, revisionId, status, ticket };
}

export async function confirmUpload(
  config: CloudClientConfig,
  token: string,
  assetId: string,
  revisionId: string,
): Promise<WireAssetSummary> {
  const path = `/assets/${encodeURIComponent(assetId)}/revisions/${encodeURIComponent(revisionId)}/confirm`;
  const data = await requestJson(config, token, "POST", path);
  const asset = parseAsset(data);
  if (!asset) throw new Error("confirm upload returned an invalid body");
  return asset;
}

export async function cancelUpload(
  config: CloudClientConfig,
  token: string,
  assetId: string,
  revisionId: string,
): Promise<{ released: boolean }> {
  const path = `/assets/${encodeURIComponent(assetId)}/revisions/${encodeURIComponent(revisionId)}/cancel`;
  const data = await requestJson(config, token, "POST", path);
  if (!isRecord(data) || typeof data["released"] !== "boolean") {
    throw new Error("cancel upload returned an invalid body");
  }
  return { released: data["released"] };
}

export async function downloadUrl(
  config: CloudClientConfig,
  token: string,
  assetId: string,
): Promise<DownloadUrlResult> {
  const data = await requestJson(
    config,
    token,
    "GET",
    `/assets/${encodeURIComponent(assetId)}/download-url`,
  );
  if (!isRecord(data)) throw new Error("download-url returned an invalid body");
  const asset = parseAsset(data["asset"]);
  const url = data["downloadUrl"];
  if (!asset || typeof url !== "string") throw new Error("download-url returned an invalid body");
  const rawExpiry = data["expiresAt"];
  const expiresAt =
    typeof rawExpiry === "number"
      ? rawExpiry
      : typeof rawExpiry === "string"
        ? Date.parse(rawExpiry)
        : 0;
  return { asset, downloadUrl: url, expiresAt: Number.isNaN(expiresAt) ? 0 : expiresAt };
}

export async function getCloudAsset(
  config: CloudClientConfig,
  token: string,
  assetId: string,
): Promise<WireAssetSummary | null> {
  let data: unknown;
  try {
    data = await requestJson(config, token, "GET", `/assets/${encodeURIComponent(assetId)}`);
  } catch (error) {
    if (isCloudAssetsError(error) && error.kind === "not-available") return null;
    throw error;
  }
  const asset = parseAsset(data);
  if (!asset) throw new Error("get asset returned an invalid body");
  return asset;
}

export async function deleteCloudCopy(
  config: CloudClientConfig,
  token: string,
  assetId: string,
): Promise<{ deleted: boolean }> {
  let res: Response;
  try {
    res = await fetch(`${config.serverUrl}/api/v1/assets/${encodeURIComponent(assetId)}/cloud`, {
      method: "DELETE",
      headers: authHeaders(token, false),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw { kind: "network" } satisfies CloudAssetsError;
  }
  if (res.status === 401) throw { kind: "unauthorized" } satisfies CloudAssetsError;
  if (res.status === 404) throw { kind: "not-available" } satisfies CloudAssetsError;
  if (res.status === 403) throw { kind: "forbidden" } satisfies CloudAssetsError;
  if (!res.ok) throw await errorFromResponse(res);
  let parsed: unknown;
  try {
    parsed = await res.json();
  } catch {
    throw { kind: "network" } satisfies CloudAssetsError;
  }
  const body = isRecord(parsed) ? parsed : {};
  const data = isRecord(body["data"]) ? body["data"] : null;
  if (!data || typeof data["deleted"] !== "boolean") {
    throw new Error("delete cloud copy returned an invalid body");
  }
  return { deleted: data["deleted"] };
}
