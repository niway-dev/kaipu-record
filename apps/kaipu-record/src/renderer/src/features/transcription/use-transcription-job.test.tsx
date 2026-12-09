import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runTranscriptionJob } from "./audio/run-transcription-job";
import { resetTranscriptionJobStore, startTranscription } from "./transcription-job-store";
import { useTranscriptionJob } from "./use-transcription-job";

const provider = vi.hoisted(() => ({ active: null as { id: string } | null, present: false }));
vi.mock("@renderer/features/workspaces/workspaces-context", () => ({
  useOptionalWorkspaces: () => (provider.present ? { active: provider.active } : null),
}));
vi.mock("./audio/run-transcription-job", () => ({ runTranscriptionJob: vi.fn() }));
vi.mock("./use-transcription-status", () => ({ refreshTranscriptionStatus: vi.fn() }));

const ARGS = {
  itemId: "rec",
  assetId: "asset-1",
  modelId: "model-1",
  mediaUrl: "kaipu-media://rec.mp4",
  durationMs: 1000,
};

/** Starts a job in `workspaceId` that stays running until the test ends. */
function startRunning(workspaceId?: string): void {
  vi.mocked(runTranscriptionJob).mockImplementationOnce(() => new Promise(() => {}));
  void startTranscription({ ...ARGS, ...(workspaceId ? { workspaceId } : {}) });
}

function inWorkspace(id: string | null): void {
  provider.present = true;
  provider.active = id === null ? null : { id };
}

beforeEach(() => {
  provider.present = false;
  provider.active = null;
  resetTranscriptionJobStore();
  vi.mocked(runTranscriptionJob).mockReset();
});
afterEach(cleanup);

describe("useTranscriptionJob", () => {
  it("owns a running job of the same item in the same workspace", () => {
    inWorkspace("ws-a");
    const { result } = renderHook(() => useTranscriptionJob("rec"));
    act(() => startRunning("ws-a"));
    expect(result.current.running?.itemId).toBe("rec");
    expect(result.current.busyElsewhere).toBe(false);
  });

  it("reports busy elsewhere for the same item id running in another workspace", () => {
    inWorkspace("ws-b");
    const { result } = renderHook(() => useTranscriptionJob("rec"));
    act(() => startRunning("ws-a"));
    expect(result.current.running).toBeNull();
    expect(result.current.busyElsewhere).toBe(true);
    expect(result.current.failure).toBeNull();
  });

  it("owns the job outside a provider, as pages rendered alone do", () => {
    const { result } = renderHook(() => useTranscriptionJob("rec"));
    act(() => startRunning("ws-a"));
    expect(result.current.running?.itemId).toBe("rec");
    expect(result.current.busyElsewhere).toBe(false);
  });

  it("owns a job whose workspace is not known yet", () => {
    inWorkspace("ws-b");
    const { result } = renderHook(() => useTranscriptionJob("rec"));
    act(() => startRunning());
    expect(result.current.running?.itemId).toBe("rec");
  });

  it("another item's job is still busy elsewhere", () => {
    inWorkspace("ws-a");
    const { result } = renderHook(() => useTranscriptionJob("other"));
    act(() => startRunning("ws-a"));
    expect(result.current.running).toBeNull();
    expect(result.current.busyElsewhere).toBe(true);
  });
});
