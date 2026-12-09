import { describe, expect, it } from "vitest";
import type { TranscriptionModelInfo, TranscriptionStatus } from "@shared/types/transcription";
import { resolveActiveModel } from "./active-model";

const V3 = "parakeet-tdt-0.6b-v3-int8";
const V2 = "parakeet-tdt-0.6b-v2-int8";

function model(id: string, status: TranscriptionModelInfo["status"]): TranscriptionModelInfo {
  return {
    id,
    label: id,
    languages: ["en"],
    sizeBytes: 1,
    location: "/m",
    license: { name: "l", attribution: "a", url: "u" },
    status,
  };
}

function statusOf(
  v3: TranscriptionModelInfo["status"],
  v2: TranscriptionModelInfo["status"],
  availability: TranscriptionStatus["availability"] = { status: "available" },
): TranscriptionStatus {
  return {
    availability,
    defaultModelId: V3,
    models: [model(V3, v3), model(V2, v2)],
    job: null,
  };
}

const READY = { state: "ready" } as const;
const MISSING = { state: "missing" } as const;
const FAILED = { state: "failed", reason: "network" } as const;
const DOWNLOADING = { state: "downloading", receivedBytes: 1, totalBytes: 2 } as const;

describe("resolveActiveModel", () => {
  it("returns null without a status", () => {
    expect(resolveActiveModel(null, V2)).toBeNull();
  });

  it("returns null when transcription is unavailable on this machine", () => {
    const status = statusOf(READY, READY, {
      status: "unavailable",
      reason: "unsupported-platform",
    });
    expect(resolveActiveModel(status, null)).toBeNull();
  });

  it("1. prefers the preferred model when it is installed", () => {
    expect(resolveActiveModel(statusOf(READY, READY), V2)?.id).toBe(V2);
  });

  it("2. falls back to the default model when the preferred one is not installed", () => {
    expect(resolveActiveModel(statusOf(READY, MISSING), V2)?.id).toBe(V3);
  });

  it("2. uses the default model when nothing is preferred", () => {
    expect(resolveActiveModel(statusOf(READY, READY), null)?.id).toBe(V3);
  });

  it("2. ignores an unknown preferred id", () => {
    expect(resolveActiveModel(statusOf(READY, READY), "gone-model")?.id).toBe(V3);
  });

  it("3. takes the first installed model when the default is not installed", () => {
    expect(resolveActiveModel(statusOf(MISSING, READY), null)?.id).toBe(V2);
  });

  it("4. takes a downloading model when none is installed", () => {
    expect(resolveActiveModel(statusOf(MISSING, DOWNLOADING), null)?.id).toBe(V2);
  });

  it("5. keeps a failed non-default download as the active model, so its error and retry stay", () => {
    expect(resolveActiveModel(statusOf(MISSING, FAILED), null)?.id).toBe(V2);
  });

  it("5. prefers the default model's own failure over another model's", () => {
    expect(resolveActiveModel(statusOf(FAILED, FAILED), null)?.id).toBe(V3);
  });

  it("5. offers the default model when nothing is installed or downloading", () => {
    expect(resolveActiveModel(statusOf(MISSING, MISSING), V2)?.id).toBe(V3);
  });

  it("5. offers the first model when the default id is not in the catalog", () => {
    const status = { ...statusOf(MISSING, MISSING), defaultModelId: "unknown" };
    expect(resolveActiveModel(status, null)?.id).toBe(V3);
  });
});
