import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LocalRecording } from "@shared/types";
import type { TranscriptionModelInfo, TranscriptionStatus } from "@shared/types/transcription";
import type { RecordingCompleteMeta } from "@renderer/features/recording/recorder-store";
import { resetSettingsStoreForTests } from "@renderer/features/settings/settings-store";
import { STUB_SETTINGS } from "@renderer/test/stub-settings";
import { getSnapshot, startTranscription } from "./transcription-job-store";
import {
  MIN_AUTO_TRANSCRIBE_MS,
  maybeAutoTranscribeRecording,
  useAutoTranscribeOnRecord,
} from "./use-auto-transcribe-on-record";

vi.mock("./transcription-job-store", () => ({
  getSnapshot: vi.fn(() => ({ running: null })),
  startTranscription: vi.fn(async () => ({ status: "started" })),
}));

const completeListeners = new Set<(r: LocalRecording, m: RecordingCompleteMeta) => void>();
vi.mock("@renderer/features/recording/recorder-store", () => ({
  subscribeRecordingComplete: (l: (r: LocalRecording, m: RecordingCompleteMeta) => void) => {
    completeListeners.add(l);
    return () => completeListeners.delete(l);
  },
}));

let activeWorkspaceId: string | undefined = "ws-1";
vi.mock("@renderer/features/workspaces/workspaces-context", () => ({
  useOptionalWorkspaces: () => (activeWorkspaceId ? { active: { id: activeWorkspaceId } } : null),
}));

const V3 = "parakeet-tdt-0.6b-v3-int8";
const V2 = "parakeet-tdt-0.6b-v2-int8";
const realApi = window.electronAPI;

const RECORDING: LocalRecording = {
  id: "rec one",
  assetId: "asset-1",
  kind: "recording",
  title: "T",
  filePath: "/vault/rec one.mp4",
  createdAt: 1,
  sizeBytes: 10,
  durationSeconds: 5,
  thumbnailUrl: null,
  derivedFromAssetId: null,
  sourceVideoAssetId: null,
  sourceTimeSeconds: null,
  contentSha256: null,
};
const META: RecordingCompleteMeta = { hadAudioInput: true, durationMs: 5400 };

function model(id: string, state: TranscriptionModelInfo["status"]): TranscriptionModelInfo {
  return {
    id,
    label: id,
    languages: ["en"],
    sizeBytes: 1,
    location: "/m",
    license: { name: "l", attribution: "a", url: "u" },
    status: state,
  };
}

function statusOf(over: Partial<TranscriptionStatus> = {}): TranscriptionStatus {
  return {
    availability: { status: "available" },
    defaultModelId: V3,
    models: [model(V3, { state: "ready" })],
    job: null,
    ...over,
  };
}

let getTranscriptionStatus: ReturnType<typeof vi.fn>;

function stub(over: { status?: TranscriptionStatus | null; settings?: object } = {}): void {
  getTranscriptionStatus = vi.fn(async () => {
    if (over.status === null) throw new Error("ipc failed");
    return over.status ?? statusOf();
  });
  window.electronAPI = {
    ...realApi,
    getTranscriptionStatus,
    getSettings: async () => ({ ...STUB_SETTINGS, ...over.settings }),
  } as typeof window.electronAPI;
}

beforeEach(() => {
  resetSettingsStoreForTests();
  vi.mocked(startTranscription).mockClear();
  vi.mocked(getSnapshot).mockReturnValue({ running: null } as never);
  completeListeners.clear();
  activeWorkspaceId = "ws-1";
  stub();
});

afterEach(() => {
  window.electronAPI = realApi;
});

describe("maybeAutoTranscribeRecording", () => {
  it("starts an automatic job with the resolved model, workspace, media URL and rounded duration", async () => {
    await expect(maybeAutoTranscribeRecording(RECORDING, META, "ws-1")).resolves.toBe(true);
    expect(startTranscription).toHaveBeenCalledOnce();
    expect(startTranscription).toHaveBeenCalledWith({
      itemId: "rec one",
      assetId: "asset-1",
      workspaceId: "ws-1",
      modelId: V3,
      mediaUrl: expect.stringContaining("kaipu-media://recording/rec%20one"),
      durationMs: 5400,
      automatic: true,
    });
  });

  it("leaves workspaceId out when none is known, and rounds a fractional duration", async () => {
    await maybeAutoTranscribeRecording(RECORDING, { hadAudioInput: true, durationMs: 800.6 });
    const args = vi.mocked(startTranscription).mock.calls[0]![0];
    expect(args).not.toHaveProperty("workspaceId");
    expect(args.durationMs).toBe(801);
  });

  it("uses the model the user preferred when it is installed", async () => {
    stub({
      status: statusOf({ models: [model(V3, { state: "ready" }), model(V2, { state: "ready" })] }),
      settings: { transcriptionModelId: V2 },
    });
    await maybeAutoTranscribeRecording(RECORDING, META);
    expect(vi.mocked(startTranscription).mock.calls[0]![0].modelId).toBe(V2);
  });

  it("uses any installed model when only a non-default one is installed", async () => {
    stub({
      status: statusOf({
        models: [model(V3, { state: "missing" }), model(V2, { state: "ready" })],
      }),
    });
    await maybeAutoTranscribeRecording(RECORDING, META);
    expect(vi.mocked(startTranscription).mock.calls[0]![0].modelId).toBe(V2);
  });

  it("starts exactly at the minimum duration", async () => {
    await expect(
      maybeAutoTranscribeRecording(RECORDING, {
        hadAudioInput: true,
        durationMs: MIN_AUTO_TRANSCRIBE_MS,
      }),
    ).resolves.toBe(true);
  });

  describe("skips without asking main for anything when the take cannot carry speech", () => {
    const cases: [string, LocalRecording, RecordingCompleteMeta | undefined][] = [
      ["no meta (a legacy listener call)", RECORDING, undefined],
      ["no audio input", RECORDING, { hadAudioInput: false, durationMs: 5000 }],
      ["shorter than the minimum", RECORDING, { hadAudioInput: true, durationMs: 499 }],
      ["not a recording", { ...RECORDING, kind: "gif" }, META],
    ];
    for (const [name, recording, meta] of cases) {
      it(name, async () => {
        await expect(maybeAutoTranscribeRecording(recording, meta)).resolves.toBe(false);
        expect(getTranscriptionStatus).not.toHaveBeenCalled();
        expect(startTranscription).not.toHaveBeenCalled();
      });
    }
  });

  it("skips when the user turned automatic transcription off", async () => {
    stub({ settings: { autoTranscribeRecordings: false } });
    await expect(maybeAutoTranscribeRecording(RECORDING, META)).resolves.toBe(false);
    expect(getTranscriptionStatus).not.toHaveBeenCalled();
    expect(startTranscription).not.toHaveBeenCalled();
  });

  it("skips quietly when this window already runs a job", async () => {
    vi.mocked(getSnapshot).mockReturnValue({ running: { itemId: "other" } } as never);
    await expect(maybeAutoTranscribeRecording(RECORDING, META)).resolves.toBe(false);
    expect(startTranscription).not.toHaveBeenCalled();
  });

  it("skips quietly when main reports a job (another window)", async () => {
    stub({ status: statusOf({ job: { jobId: "j", id: "x" } as never }) });
    await expect(maybeAutoTranscribeRecording(RECORDING, META)).resolves.toBe(false);
    expect(startTranscription).not.toHaveBeenCalled();
  });

  it("skips when the platform cannot transcribe", async () => {
    stub({ status: statusOf({ availability: { status: "unavailable" } as never }) });
    await expect(maybeAutoTranscribeRecording(RECORDING, META)).resolves.toBe(false);
    expect(startTranscription).not.toHaveBeenCalled();
  });

  it("skips when the status cannot be read", async () => {
    stub({ status: null });
    await expect(maybeAutoTranscribeRecording(RECORDING, META)).resolves.toBe(false);
    expect(startTranscription).not.toHaveBeenCalled();
  });

  for (const state of [
    { state: "missing" },
    { state: "downloading", receivedBytes: 1, totalBytes: 2 },
    { state: "failed", reason: "network" },
  ] as TranscriptionModelInfo["status"][]) {
    it(`never starts, prompts or downloads when the only model is ${state.state}`, async () => {
      const downloadTranscriptionModel = vi.fn();
      stub({ status: statusOf({ models: [model(V3, state)] }) });
      window.electronAPI = { ...window.electronAPI, downloadTranscriptionModel } as never;
      await expect(maybeAutoTranscribeRecording(RECORDING, META)).resolves.toBe(false);
      expect(startTranscription).not.toHaveBeenCalled();
      expect(downloadTranscriptionModel).not.toHaveBeenCalled();
    });
  }

  it("swallows a start that rejects", async () => {
    vi.mocked(startTranscription).mockRejectedValueOnce(new Error("boom"));
    await expect(maybeAutoTranscribeRecording(RECORDING, META)).resolves.toBe(true);
  });
});

describe("useAutoTranscribeOnRecord", () => {
  const emit = async (meta: RecordingCompleteMeta | undefined = META): Promise<void> => {
    for (const l of completeListeners) l(RECORDING, meta as RecordingCompleteMeta);
    await vi.waitFor(() => expect(getTranscriptionStatus).toHaveBeenCalled());
  };

  it("starts a job when a recording completes, and stops listening on unmount", async () => {
    const { unmount } = renderHook(() => useAutoTranscribeOnRecord());
    expect(completeListeners.size).toBe(1);
    await emit();
    await vi.waitFor(() => expect(startTranscription).toHaveBeenCalledOnce());
    unmount();
    expect(completeListeners.size).toBe(0);
  });

  it("reads the workspace that is active when the recording finishes, not the one at mount", async () => {
    const { rerender } = renderHook(() => useAutoTranscribeOnRecord());
    activeWorkspaceId = "ws-2";
    rerender();
    expect(completeListeners.size).toBe(1); // still the one subscription
    await emit();
    await vi.waitFor(() => expect(startTranscription).toHaveBeenCalledOnce());
    expect(vi.mocked(startTranscription).mock.calls[0]![0].workspaceId).toBe("ws-2");
  });
});
