import { describe, expect, it } from "vitest";
import { createTranslator } from "@kaipu/i18n";
import en from "@kaipu/i18n/messages/en";
import es from "@kaipu/i18n/messages/es";
import {
  enqueueDownloadReasonKey,
  enqueueUploadReasonKey,
  progressPercent,
  transferFailedCopy,
  transferLine,
  transferStateKey,
} from "./transfer-copy";
import type { TransferView } from "@shared/types/cloud-transfers";

const t = createTranslator({ locale: "en", messages: en, namespace: "transfers" });

describe("transfer copy", () => {
  it("gives every transfer state a line, direction-aware for queued and failed", () => {
    const states: TransferView["state"][] = [
      "queued",
      "preparing",
      "uploading",
      "verifying",
      "downloading",
      "paused-offline",
      "paused-auth",
      "interrupted",
      "cancelling",
      "failed",
      "deleting",
    ];
    for (const state of states) {
      expect(transferStateKey(state, "upload")).toBeTruthy();
      expect(transferStateKey(state, "download")).toBeTruthy();
    }
    expect(transferStateKey("queued", "upload")).toBe("stateQueuedUpload");
    expect(transferStateKey("queued", "download")).toBe("stateQueuedDownload");
    expect(transferStateKey("failed", "upload")).toBe("stateFailedUpload");
    expect(transferStateKey("failed", "download")).toBe("stateFailedDownload");
    for (const direction of ["upload", "download"] as const) {
      for (const state of states) {
        const line = transferLine(t, {
          state,
          direction,
          progress: null,
          error: null,
          missingBytes: null,
        });
        expect(line).not.toBeNull();
        expect(line).not.toMatch(/^transfers\./);
      }
    }
  });

  it("shows a real percentage only when bytes are known", () => {
    expect(progressPercent({ sentBytes: 50, totalBytes: 200 })).toBe(25);
    expect(progressPercent(null)).toBeNull();
    expect(
      transferLine(t, {
        state: "uploading",
        direction: "upload",
        progress: { sentBytes: 50, totalBytes: 200 },
        error: null,
        missingBytes: null,
      }),
    ).toBe("Uploading 25%");
    expect(
      transferLine(t, {
        state: "preparing",
        direction: "upload",
        progress: null,
        error: null,
        missingBytes: null,
      }),
    ).toBe("Preparing…");
  });

  it("uses the server missing bytes for a quota failure, with the Spanish copy", () => {
    expect(transferFailedCopy(t, { error: "quota-exceeded", missingBytes: 250_000_000 })).toBe(
      "Free up 250 MB to continue",
    );
    const esT = createTranslator({ locale: "es", messages: es, namespace: "transfers" });
    expect(transferFailedCopy(esT, { error: "quota-exceeded", missingBytes: 250_000_000 })).toBe(
      "Capacidad insuficiente. Libera 250 MB para continuar. Borra archivos o cambia de plan.",
    );
    expect(transferFailedCopy(esT, { error: "quota-exceeded", missingBytes: null })).toBe(
      "Capacidad insuficiente. Borra archivos o cambia de plan",
    );
  });

  it("maps every enqueue and command reason to a real message key", () => {
    for (const reason of [
      "flag-off",
      "signed-out",
      "invalid-id",
      "not-found",
      "asset-mismatch",
      "gif",
      "metadata-issue",
      "evicted",
      "still-copying",
      "local-only",
      "already-uploading",
      "already-in-cloud",
      "workspace-unavailable",
      "store-unavailable",
      "unknown",
    ] as const) {
      expect(t(enqueueUploadReasonKey(reason))).not.toMatch(/^transfers\./);
    }
    for (const reason of [
      "flag-off",
      "signed-out",
      "invalid-id",
      "not-in-cloud",
      "in-trash",
      "already-local",
      "already-downloading",
      "workspace-unavailable",
      "store-unavailable",
      "unknown",
    ] as const) {
      expect(t(enqueueDownloadReasonKey(reason))).not.toMatch(/^transfers\./);
    }
  });
});
