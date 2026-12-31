import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { LocalRecording, RecordingSettings } from "@shared/types";
import { DEFAULT_AUDIO_SETTINGS, type AudioSettings } from "@shared/audio-settings";
import type { AppSettings, ControlCommand } from "@shared/types/ipc";
import {
  prepareEngine,
  type EngineHandle,
  type EngineOptions,
  type PreparedEngine,
} from "@renderer/features/recording/recorder-engine";
// Type-only (erased at runtime), so it does not run the store's import-time side effect early.
import type { StartInput } from "./recorder-store";
import { reportError } from "@renderer/features/analytics";
import { dismissToast, getToasts } from "@renderer/ui/toast-store";
import { DEFAULT_LOCALE } from "@kaipu/i18n";
import es from "@kaipu/i18n/messages/es";
import en from "@kaipu/i18n/messages/en";
import {
  loadSettings,
  resetSettingsStoreForTests,
  settingsSubscriberCount,
} from "@renderer/features/settings/settings-store";
import { STUB_SETTINGS } from "../../test/stub-settings";
import { installSettingsIpc, type SettingsIpc } from "../../test/settings-ipc";

// Assert the copy the store actually emits, resolved for whatever locale the app
// falls back to — hard-coding a Spanish word here broke the moment the default
// became English.
const messages = DEFAULT_LOCALE === "es" ? es : en;

vi.mock("@renderer/features/recording/recorder-engine", () => ({ prepareEngine: vi.fn() }));
vi.mock("@renderer/features/analytics", () => ({ reportError: vi.fn() }));

const prepareEngineMock = vi.mocked(prepareEngine);
const reportErrorMock = vi.mocked(reportError);

const callOrder: string[] = [];
const commands: Array<(command: ControlCommand) => void> = [];
const recordingCreateMock = vi.fn(async () => {
  callOrder.push("recordingCreate");
  return { tempPath: "/tmp/s" };
});
const recordingStartMock = vi.fn(() => callOrder.push("recordingStart"));
const recordingStopMock = vi.fn(() => callOrder.push("recordingStop"));
window.electronAPI.recordingCreate = recordingCreateMock;
window.electronAPI.recordingStart = recordingStartMock;
window.electronAPI.recordingStop = recordingStopMock;
window.electronAPI.onRecordingCommand = vi.fn((callback) => {
  commands.push(callback);
  return () => {};
});
// The countdown length and the take's audio settings come from the window's settings store,
// which the recorder store primes at import. Every test gets a fresh fake main process and a
// started store (the window just loaded), and plays main's broadcasts through `ipc`.
let ipc: SettingsIpc;
beforeEach(() => {
  ipc = installSettingsIpc(STUB_SETTINGS as unknown as AppSettings);
  void loadSettings();
});
/** A settings broadcast: the persisted defaults with these fields changed. */
const broadcastSettings = (patch: Record<string, unknown>): void =>
  ipc.broadcast({ ...STUB_SETTINGS, ...patch } as unknown as AppSettings);

// The store registers its command listener as a MODULE-LEVEL side effect at
// import time (that's the whole point — it must outlive any page's mount), so
// the `window.electronAPI.onRecordingCommand` mock above MUST be in place
// before this import runs. Vitest supports top-level await for exactly this.
const store = await import("./recorder-store");

const RECORDING: LocalRecording = {
  id: "recording-x",
  assetId: "00000000-0000-0000-0000-000000000001",
  title: "T",
  filePath: "/vault/recording-x.mp4",
  createdAt: 1,
  sizeBytes: 10,
  durationSeconds: 5,
  thumbnailUrl: null,
  kind: "recording",
  derivedFromAssetId: null,
  sourceVideoAssetId: null,
  sourceTimeSeconds: null,
  contentSha256: null,
};

const input = {
  sourceId: "screen:1",
  sourceName: "Screen 1",
  microphoneDeviceId: "mic-1",
  systemAudio: false,
  audio: DEFAULT_AUDIO_SETTINGS,
};

function fakeEngine(over: Partial<EngineHandle> = {}): EngineHandle {
  const engine: EngineHandle = {
    pause: vi.fn(),
    resume: vi.fn(),
    stop: vi.fn(async () => {}),
    readLevels: vi.fn(() => [0, 0, 0, 0, 0]),
    readMicLevels: vi.fn(() => [0, 0, 0, 0, 0]),
    thumbnail: Promise.resolve(null),
    outputSize: { width: 1662, height: 1080 },
    firstMediaTimestamp: Promise.resolve({ rendererMs: 0, quality: "estimated" as const }),
    hasSystemAudio: true,
    setMicrophoneEnabled: vi.fn(async () => "ok" as const),
    setSystemAudioEnabled: vi.fn(() => "ok" as const),
    setMicLevel: vi.fn(),
    setNoiseSuppression: vi.fn(async () => "ok" as const),
    setSystemAudioVolume: vi.fn(() => "ok" as const),
    setDucking: vi.fn(() => "ok" as const),
    transport: "chromium",
    webcam: null,
    endWebcam: vi.fn(),
    // The engine's default without a relay: off is refused, the store ends the file instead.
    turnWebcamOff: vi.fn(() => false),
    turnWebcamOn: vi.fn(async () => "unavailable" as const),
    hasWebcamFile: vi.fn(() => engine.webcam !== null),
    ...over,
  };
  return engine;
}

/**
 * A take acquired but not begun (`prepareEngine`): `begin` hands out `handle`. Its live
 * controls are the handle's own spies, as in the engine, where both share one set.
 */
type FakePrepared = Omit<PreparedEngine, "begin" | "release"> & {
  begin: Mock<() => Promise<EngineHandle>>;
  release: Mock<() => void>;
};
function fakePrepared(handle: EngineHandle = fakeEngine()): FakePrepared {
  return {
    hasSystemAudio: handle.hasSystemAudio,
    setMicrophoneEnabled: handle.setMicrophoneEnabled,
    setSystemAudioEnabled: handle.setSystemAudioEnabled,
    setMicLevel: handle.setMicLevel,
    setNoiseSuppression: handle.setNoiseSuppression,
    setSystemAudioVolume: handle.setSystemAudioVolume,
    setDucking: handle.setDucking,
    endWebcam: handle.endWebcam,
    turnWebcamOff: handle.turnWebcamOff,
    turnWebcamOn: handle.turnWebcamOn,
    hasWebcamFile: handle.hasWebcamFile,
    begin: vi.fn(async () => {
      callOrder.push("begin");
      return handle;
    }),
    release: vi.fn(),
  };
}

/** A `prepareEngine` that settles when the test says so, and the options it was given. */
function pendingPrepare(): {
  resolve: (prepared: FakePrepared) => void;
  reject: (error: unknown) => void;
  options: () => EngineOptions;
} {
  let resolve!: (prepared: FakePrepared) => void;
  let reject!: (error: unknown) => void;
  let options: EngineOptions | null = null;
  prepareEngineMock.mockImplementation((opts) => {
    options = opts;
    return new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
  });
  return {
    resolve: (prepared) => resolve(prepared),
    reject: (error) => reject(error),
    options: () => options!,
  };
}

describe("recorder-store", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    callOrder.length = 0;
    recordingCreateMock.mockClear();
    recordingStartMock.mockClear();
    recordingStopMock.mockClear();
    prepareEngineMock.mockReset();
    prepareEngineMock.mockImplementation(async () => fakePrepared());
    reportErrorMock.mockClear();
    window.electronAPI.recordingWrite = vi.fn();
    window.electronAPI.recordingFinalize = vi.fn(async () => RECORDING);
    window.electronAPI.recordingAbort = vi.fn(async () => {});
    window.electronAPI.recordingReportTick = vi.fn();
    window.electronAPI.waitForCountdownVisible = vi.fn(async () => {});
    // The app is already out of sight (a region countdown) unless a test says otherwise.
    window.electronAPI.recordingHideMainWindow = vi.fn(async () => false);
    window.electronAPI.reportRecordTiming = vi.fn();
    // Every test must leave the store idle for the next one — assert that
    // invariant up front so a leaky test fails loudly instead of silently
    // breaking an unrelated later test via a stuck non-idle status.
    expect(store.getRecorderSnapshot()).toEqual({ status: "idle", countdown: null });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("counts down 3 → 2 → 1 while acquiring the take, then hides the window before it encodes", async () => {
    prepareEngineMock.mockImplementation(async () => {
      callOrder.push("prepareEngine");
      return fakePrepared();
    });

    store.requestStartRecording(() => input);
    expect(store.getRecorderSnapshot()).toEqual({ status: "counting", countdown: 3 });

    await vi.advanceTimersByTimeAsync(1000);
    expect(store.getRecorderSnapshot().countdown).toBe(2);
    // Acquired during the countdown; the app is left where it is and nothing is encoded.
    expect(callOrder).toEqual(["recordingCreate", "prepareEngine"]);
    expect(window.electronAPI.recordingStart).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1000);
    expect(store.getRecorderSnapshot().countdown).toBe(1);
    await vi.advanceTimersByTimeAsync(1000);

    expect(store.getRecorderSnapshot().status).toBe("recording");
    expect(window.electronAPI.recordingCreate).toHaveBeenCalledOnce();
    expect(window.electronAPI.recordingStart).toHaveBeenCalledWith(
      expect.objectContaining({ sourceId: "screen:1", sourceName: "Screen 1" }),
    );
    // The window-hide (recordingStart) must precede the first encoded frame (begin).
    expect(callOrder).toEqual(["recordingCreate", "prepareEngine", "recordingStart", "begin"]);

    await stopAndSettle();
  });

  it("holds the first tick until main says the countdown is on screen", async () => {
    let visible!: () => void;
    window.electronAPI.waitForCountdownVisible = vi.fn(
      () => new Promise<void>((resolve) => (visible = resolve)),
    );
    store.requestStartRecording(() => input);
    // The shade is still loading: "3" stays, however long that takes (up to the cap).
    await vi.advanceTimersByTimeAsync(1000);
    expect(store.getRecorderSnapshot().countdown).toBe(3);

    visible();
    await vi.advanceTimersByTimeAsync(999);
    expect(store.getRecorderSnapshot().countdown).toBe(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(store.getRecorderSnapshot().countdown).toBe(2);
    store.stopOrCancelRecording();
  });

  it("runs the countdown anyway when main never says it is visible", async () => {
    window.electronAPI.waitForCountdownVisible = vi.fn(() => new Promise<void>(() => {}));
    store.requestStartRecording(() => input);
    await vi.advanceTimersByTimeAsync(1500);
    expect(store.getRecorderSnapshot().countdown).toBe(3);
    await vi.advanceTimersByTimeAsync(1000);
    expect(store.getRecorderSnapshot().countdown).toBe(2);
    store.stopOrCancelRecording();
  });

  it("stays cancelled when cancelled while waiting for the countdown to show", async () => {
    let visible!: () => void;
    window.electronAPI.waitForCountdownVisible = vi.fn(
      () => new Promise<void>((resolve) => (visible = resolve)),
    );
    store.requestStartRecording(() => input);
    store.stopOrCancelRecording();
    visible();
    await vi.advanceTimersByTimeAsync(5000);
    expect(store.getRecorderSnapshot().status).toBe("idle");
    expect(window.electronAPI.recordingCreate).not.toHaveBeenCalled();
  });

  it("reports each pending phase to main so the countdown can be drawn on the region", async () => {
    const reports = vi.fn();
    window.electronAPI.reportRecorderPhase = reports;
    store.requestStartRecording(() => input);
    await vi.advanceTimersByTimeAsync(1000);
    store.stopOrCancelRecording();
    expect(reports.mock.calls.map(([report]) => report)).toEqual([
      { phase: "counting", value: 3 },
      { phase: "counting", value: 2 },
      { phase: "idle" },
    ]);

    reports.mockClear();
    store.requestStartRecording(() => input);
    await vi.advanceTimersByTimeAsync(3000);
    expect(store.getRecorderSnapshot().status).toBe("recording");
    expect(reports.mock.calls.map(([report]) => report)).toEqual([
      { phase: "counting", value: 3 },
      { phase: "counting", value: 2 },
      { phase: "counting", value: 1 },
      { phase: "starting" },
    ]);
    await stopAndSettle();
  });

  it("resolves the take's input again when the countdown ends, and acquires again when it changed", async () => {
    // Main starts a take chosen on the overlay by broadcasting the new source and area, then
    // requesting a start; the broadcast may reach React after the request. The take records
    // what the input says when the countdown ends (see applyRecordTarget): an acquisition made
    // during the countdown with an older input is released, not recorded.
    let current: StartInput = input;
    const early = fakePrepared();
    const fresh = fakePrepared();
    prepareEngineMock.mockResolvedValueOnce(early).mockResolvedValueOnce(fresh);
    store.requestStartRecording(() => current);
    await vi.advanceTimersByTimeAsync(1000);
    expect(prepareEngineMock).toHaveBeenCalledWith(
      expect.objectContaining({ sourceId: "screen:1" }),
    );

    const area = {
      displayId: 2,
      rect: { x: 0, y: 0, width: 640, height: 360 },
      displaySize: { width: 1512, height: 982 },
    };
    current = { ...input, sourceId: "screen:2", sourceName: "Area", area };
    await vi.advanceTimersByTimeAsync(2000);

    expect(window.electronAPI.recordingStart).toHaveBeenCalledWith({
      sourceId: "screen:2",
      sourceName: "Area",
      area,
    });
    expect(prepareEngineMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ sourceId: "screen:2", area }),
    );
    expect(early.begin).not.toHaveBeenCalled();
    expect(early.release).toHaveBeenCalledOnce();
    expect(window.electronAPI.recordingAbort).toHaveBeenCalledOnce(); // the early take's file
    expect(fresh.begin).toHaveBeenCalledOnce();
    expect(store.getRecorderSnapshot().status).toBe("recording");

    await stopAndSettle();
  });

  it("cancelling during the countdown never starts the engine", async () => {
    store.requestStartRecording(() => input);
    store.stopOrCancelRecording();

    expect(store.getRecorderSnapshot()).toEqual({ status: "idle", countdown: null });
    await vi.advanceTimersByTimeAsync(5000);
    expect(prepareEngineMock).not.toHaveBeenCalled();
    expect(window.electronAPI.recordingCreate).not.toHaveBeenCalled();
  });

  it("a 'stop' command relayed from the bar cancels a pending countdown instead of being ignored", async () => {
    store.requestStartRecording(() => input);
    commands[0]("stop");

    expect(store.getRecorderSnapshot()).toEqual({ status: "idle", countdown: null });
    await vi.advanceTimersByTimeAsync(5000);
    expect(prepareEngineMock).not.toHaveBeenCalled();
  });

  it("cancelling during the 'starting' gap restores the app at once and releases the engine when it resolves", async () => {
    const acquisition = pendingPrepare();
    const prepared = fakePrepared();

    store.requestStartRecording(() => input);
    await vi.advanceTimersByTimeAsync(3000);
    expect(store.getRecorderSnapshot().status).toBe("starting");

    store.stopOrCancelRecording(); // arrives during the acquire gap — no engine yet
    // Not deferred to the engine: the window comes back and the store is idle right away.
    expect(store.getRecorderSnapshot()).toEqual({ status: "idle", countdown: null });
    expect(window.electronAPI.recordingStop).toHaveBeenCalledOnce();

    acquisition.resolve(prepared);
    await vi.advanceTimersByTimeAsync(0);

    expect(prepared.release).toHaveBeenCalledOnce();
    expect(prepared.begin).not.toHaveBeenCalled();
    expect(window.electronAPI.recordingAbort).toHaveBeenCalledOnce();
    expect(store.getRecorderSnapshot()).toEqual({ status: "idle", countdown: null });
    expect(window.electronAPI.recordingStop).toHaveBeenCalledOnce();
  });

  it("a cancel before main confirms the session never starts the engine", async () => {
    // The take's file is created first (IPC). A cancel landing in that gap must not let the
    // engine acquire the screen and mic afterwards.
    let resolveCreate!: (value: { tempPath: string }) => void;
    window.electronAPI.recordingCreate = vi.fn(
      () => new Promise<{ tempPath: string }>((resolve) => (resolveCreate = resolve)),
    );
    try {
      store.requestStartRecording(() => input);
      await vi.advanceTimersByTimeAsync(3000);
      expect(store.getRecorderSnapshot().status).toBe("starting");

      store.stopOrCancelRecording(); // recordingCreate still pending
      resolveCreate({ tempPath: "/tmp/late" });
      await vi.advanceTimersByTimeAsync(0);

      expect(prepareEngineMock).not.toHaveBeenCalled();
      expect(window.electronAPI.recordingAbort).toHaveBeenCalledWith(
        expect.stringMatching(/^session-/),
      );
      expect(store.getRecorderSnapshot()).toEqual({ status: "idle", countdown: null });
    } finally {
      window.electronAPI.recordingCreate = recordingCreateMock;
    }
  });

  it("a cancel during 'starting' works even when the engine never settles", async () => {
    pendingPrepare();

    store.requestStartRecording(() => input);
    await vi.advanceTimersByTimeAsync(3000);
    expect(store.getRecorderSnapshot().status).toBe("starting");

    commands[0]("stop"); // the bar's Stop, the tray, the stop shortcut
    expect(store.getRecorderSnapshot()).toEqual({ status: "idle", countdown: null });
    expect(window.electronAPI.recordingStop).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(0);
    expect(window.electronAPI.recordingAbort).toHaveBeenCalledWith(
      expect.stringMatching(/^session-/),
    );

    // Nothing is left blocking: a new start is accepted, and the hung one never reports.
    store.requestStartRecording(() => input);
    expect(store.getRecorderSnapshot().status).toBe("counting");
    store.stopOrCancelRecording();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reportErrorMock).not.toHaveBeenCalled();
    expect(store.getRecorderSnapshot()).toEqual({ status: "idle", countdown: null });
  });

  it("fails a start that hangs, restores the app, and releases an engine that resolves late", async () => {
    const acquisition = pendingPrepare();
    const late = fakePrepared();

    store.requestStartRecording(() => input);
    await vi.advanceTimersByTimeAsync(3000);
    expect(store.getRecorderSnapshot().status).toBe("starting");

    await vi.advanceTimersByTimeAsync(10_000);
    expect(store.getRecorderSnapshot()).toEqual({ status: "idle", countdown: null });
    expect(reportErrorMock).toHaveBeenCalledOnce();
    expect(window.electronAPI.recordingStop).toHaveBeenCalledOnce();
    expect(window.electronAPI.recordingAbort).toHaveBeenCalledOnce();

    acquisition.resolve(late);
    await vi.advanceTimersByTimeAsync(0);
    expect(late.release).toHaveBeenCalledOnce();
    expect(late.begin).not.toHaveBeenCalled();
    // The chunk sink is cut off for the discarded take.
    acquisition.options().onChunk(new ArrayBuffer(4), 0);
    expect(window.electronAPI.recordingWrite).not.toHaveBeenCalled();
    expect(store.getRecorderSnapshot()).toEqual({ status: "idle", countdown: null });
  });

  it("pause and resume drive the engine and the status", async () => {
    const engine = fakeEngine();
    prepareEngineMock.mockResolvedValue(fakePrepared(engine));
    store.requestStartRecording(() => input);
    await vi.advanceTimersByTimeAsync(3000);

    store.pauseRecording();
    expect(engine.pause).toHaveBeenCalledOnce();
    expect(store.getRecorderSnapshot().status).toBe("paused");

    store.resumeRecording();
    expect(engine.resume).toHaveBeenCalledOnce();
    expect(store.getRecorderSnapshot().status).toBe("recording");

    await stopAndSettle();
  });

  it("pause and resume are ignored while the take is finalizing", async () => {
    const engine = fakeEngine();
    let finishStop!: () => void;
    engine.stop = vi.fn(() => new Promise<void>((resolve) => (finishStop = resolve)));
    prepareEngineMock.mockResolvedValue(fakePrepared(engine));
    store.requestStartRecording(() => input);
    await vi.advanceTimersByTimeAsync(3000);

    store.stopOrCancelRecording();
    try {
      expect(store.getRecorderSnapshot().status).toBe("finalizing");

      store.pauseRecording();
      store.resumeRecording();
      expect(engine.pause).not.toHaveBeenCalled();
      expect(engine.resume).not.toHaveBeenCalled();
      expect(store.getRecorderSnapshot().status).toBe("finalizing");
    } finally {
      finishStop();
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(store.getRecorderSnapshot()).toEqual({ status: "idle", countdown: null });
  });

  it("stop shows Saving, finalizes, notifies completion listeners, restores the window", async () => {
    const engine = fakeEngine();
    prepareEngineMock.mockResolvedValue(fakePrepared(engine));
    const onComplete = vi.fn();
    const unsubscribe = store.subscribeRecordingComplete(onComplete);

    store.requestStartRecording(() => input);
    await vi.advanceTimersByTimeAsync(3000);
    expect(store.getRecorderSnapshot().status).toBe("recording");

    store.stopOrCancelRecording();
    await vi.advanceTimersByTimeAsync(700); // clear the MIN_SAVING_MS dwell

    expect(window.electronAPI.recordingReportTick).toHaveBeenCalledWith(
      expect.objectContaining({ status: "saving" }),
    );
    expect(engine.stop).toHaveBeenCalledOnce();
    expect(window.electronAPI.recordingFinalize).toHaveBeenCalledOnce();
    expect(onComplete).toHaveBeenCalledWith(RECORDING, expect.any(Object));
    expect(store.getRecorderSnapshot()).toEqual({ status: "idle", countdown: null });
    unsubscribe();
  });

  it("tells completion listeners whether the take had audio input and its unfloored duration", async () => {
    const engine = fakeEngine({
      hadAudioInput: true,
      firstMediaTimestamp: Promise.resolve({ rendererMs: 3000, quality: "exact" as const }),
    });
    prepareEngineMock.mockResolvedValue(fakePrepared(engine));
    const onComplete = vi.fn();
    const unsubscribe = store.subscribeRecordingComplete(onComplete);

    store.requestStartRecording(() => input);
    await vi.advanceTimersByTimeAsync(3000);
    await vi.advanceTimersByTimeAsync(2400);
    await stopAndSettle();

    expect(onComplete).toHaveBeenCalledWith(RECORDING, { hadAudioInput: true, durationMs: 2400 });
    unsubscribe();
  });

  it("reports no audio input when the engine never had one, or does not say", async () => {
    for (const over of [{ hadAudioInput: false }, {}] as Partial<EngineHandle>[]) {
      prepareEngineMock.mockResolvedValue(fakePrepared(fakeEngine(over)));
      const onComplete = vi.fn();
      const unsubscribe = store.subscribeRecordingComplete(onComplete);
      store.requestStartRecording(() => input);
      await vi.advanceTimersByTimeAsync(3000);
      store.stopOrCancelRecording();
      await vi.advanceTimersByTimeAsync(700);
      expect(onComplete).toHaveBeenCalledWith(
        RECORDING,
        expect.objectContaining({ hadAudioInput: false }),
      );
      unsubscribe();
    }
  });

  it("finalizes with the unfloored elapsed time in durationMs, not durationSeconds * 1000", async () => {
    // t0 (first media sample) = the moment recording starts (fake performance.now() = 3000).
    const engine = fakeEngine({
      firstMediaTimestamp: Promise.resolve({ rendererMs: 3000, quality: "exact" as const }),
    });
    prepareEngineMock.mockResolvedValue(fakePrepared(engine));

    store.requestStartRecording(() => input);
    await vi.advanceTimersByTimeAsync(3000); // countdown → recording starts
    // Recording for 2.4 s: durationSeconds floors to 2, but durationMs must carry
    // the real 2400 ms — the cursor tracker's tail cut needs the unfloored value
    // (bug fix: RecordingFinalizeMeta.durationMs).
    await vi.advanceTimersByTimeAsync(2400);

    await stopAndSettle();

    expect(window.electronAPI.recordingFinalize).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ durationSeconds: 2, durationMs: 2400 }),
    );
    // NIW2-560: the default title is also the file name, so it is file-system safe.
    const [, meta] = vi.mocked(window.electronAPI.recordingFinalize).mock.calls[0]!;
    expect(meta.title).toMatch(/^Kaipu Recording \d{4}-\d{2}-\d{2} at \d{2}\.\d{2}\.\d{2}$/);
  });

  it("reports durationMs in video time: measured from the first media sample, not from when the bar started", async () => {
    // t0 (first frame) is 350 ms BEFORE the bar's clock starts (thumbnail capture ran in between).
    const engine = fakeEngine({
      firstMediaTimestamp: Promise.resolve({ rendererMs: 3000 - 350, quality: "exact" as const }),
    });
    prepareEngineMock.mockResolvedValue(fakePrepared(engine));
    store.requestStartRecording(() => input);
    await vi.advanceTimersByTimeAsync(3000); // countdown → recording starts (performance.now() = 3000)
    await vi.advanceTimersByTimeAsync(2400);
    await stopAndSettle();
    expect(window.electronAPI.recordingFinalize).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ durationSeconds: 2, durationMs: 2400 + 350 }),
    );
  });

  it("excludes a pause from the video-time duration", async () => {
    const engine = fakeEngine({
      firstMediaTimestamp: Promise.resolve({ rendererMs: 3000, quality: "exact" as const }),
    });
    prepareEngineMock.mockResolvedValue(fakePrepared(engine));
    store.requestStartRecording(() => input);
    await vi.advanceTimersByTimeAsync(3000);
    await vi.advanceTimersByTimeAsync(1000);
    store.pauseRecording();
    await vi.advanceTimersByTimeAsync(1000);
    store.resumeRecording();
    await vi.advanceTimersByTimeAsync(1400);
    await stopAndSettle();
    expect(window.electronAPI.recordingFinalize).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ durationMs: 2400 }),
    );
  });

  it("a pause before the first media sample resolves is not taken off the video time (known gap)", async () => {
    // The spec keeps this out of scope: `videoClock` only exists once t0 resolves, so a pause
    // issued before that (less than one frame; the UI cannot hit it) is unknown to it. Pinned so
    // a change here is a decision, not an accident.
    let resolveT0!: (value: { rendererMs: number; quality: "exact" }) => void;
    const engine = fakeEngine({
      firstMediaTimestamp: new Promise((resolve) => (resolveT0 = resolve)),
    });
    prepareEngineMock.mockResolvedValue(fakePrepared(engine));
    store.requestStartRecording(() => input);
    await vi.advanceTimersByTimeAsync(3000); // recording at performance.now() = 3000
    store.pauseRecording();
    await vi.advanceTimersByTimeAsync(1000);
    store.resumeRecording();
    resolveT0({ rendererMs: 3000, quality: "exact" });
    await vi.advanceTimersByTimeAsync(1400);
    await stopAndSettle();
    // The wall clock saw the pause (1400 ms); the video clock started at t0 after it and counts
    // the full 2400 ms. The wall clock still drives the bar and durationSeconds.
    expect(window.electronAPI.recordingFinalize).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ durationSeconds: 1, durationMs: 2400 }),
    );
  });

  it("falls back to the wall clock when the first media timestamp never resolves", async () => {
    const engine = fakeEngine({ firstMediaTimestamp: new Promise(() => {}) });
    prepareEngineMock.mockResolvedValue(fakePrepared(engine));
    store.requestStartRecording(() => input);
    await vi.advanceTimersByTimeAsync(3000);
    await vi.advanceTimersByTimeAsync(2400);
    await stopAndSettle();
    expect(window.electronAPI.recordingFinalize).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ durationMs: 2400 }),
    );
  });

  it("finalizes with the capture metadata: mode from the target, size from the engine", async () => {
    prepareEngineMock.mockResolvedValue(
      fakePrepared(fakeEngine({ outputSize: { width: 1280, height: 720 } })),
    );
    store.requestStartRecording(() => ({
      ...input,
      area: {
        displayId: 4,
        rect: { x: 0, y: 0, width: 640, height: 360 },
        displaySize: { width: 1512, height: 982 },
      },
    }));
    await vi.advanceTimersByTimeAsync(3000);
    await vi.advanceTimersByTimeAsync(1000);

    await stopAndSettle();

    expect(window.electronAPI.recordingFinalize).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        capture: {
          cursorPixels: "embedded",
          mode: "area",
          width: 1280,
          height: 720,
          ratio: "16:9",
          displayId: 4,
        },
      }),
    );
  });

  it("saves native wire cursor provenance through recordingFinalize", async () => {
    const handle = fakeEngine({ cursorPixels: "excluded" });
    prepareEngineMock.mockResolvedValue(fakePrepared(handle));
    store.requestStartRecording(() => input);
    await vi.advanceTimersByTimeAsync(3000);
    await vi.advanceTimersByTimeAsync(1000);
    store.pauseRecording();
    store.resumeRecording();
    await stopAndSettle();
    expect(handle.pause).toHaveBeenCalled();
    expect(handle.resume).toHaveBeenCalled();
    expect(handle.stop).toHaveBeenCalled();
    expect(window.electronAPI.recordingFinalize).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ capture: expect.objectContaining({ cursorPixels: "excluded" }) }),
    );
  });

  it("tears down and restores the window when the engine fails mid-recording", async () => {
    let onError: ((error: unknown) => void) | undefined;
    prepareEngineMock.mockImplementation(async (opts) => {
      onError = opts.onError;
      return fakePrepared();
    });
    store.requestStartRecording(() => input);
    await vi.advanceTimersByTimeAsync(3000);
    expect(store.getRecorderSnapshot().status).toBe("recording");

    onError?.(new Error("screen capture ended"));
    await vi.advanceTimersByTimeAsync(700);

    expect(store.getRecorderSnapshot()).toEqual({ status: "idle", countdown: null });
    expect(reportErrorMock).toHaveBeenCalledWith(
      messages.record.errorStopped,
      expect.any(Error),
      expect.objectContaining({ retry: expect.any(Function) }),
    );
  });

  it("a source closed by the helper (a window closing) stops and saves the take, with no error", async () => {
    let onSourceClosed: (() => void) | undefined;
    prepareEngineMock.mockImplementation(async (opts) => {
      onSourceClosed = opts.onSourceClosed;
      return fakePrepared();
    });
    store.requestStartRecording(() => input);
    await vi.advanceTimersByTimeAsync(3000);
    expect(store.getRecorderSnapshot().status).toBe("recording");

    onSourceClosed?.();
    await vi.advanceTimersByTimeAsync(700);

    expect(store.getRecorderSnapshot()).toEqual({ status: "idle", countdown: null });
    expect(reportErrorMock).not.toHaveBeenCalled();
    expect(window.electronAPI.recordingFinalize).toHaveBeenCalledOnce();
  });

  it("a window closed while the take is still starting is saved as soon as the take begins", async () => {
    let onSourceClosed: (() => void) | undefined;
    const engine = fakeEngine();
    const prepared = fakePrepared(engine);
    prepared.begin.mockImplementation(async () => {
      // The helper's end arrives while begin() still awaits (e.g. the webcam's startup).
      onSourceClosed?.();
      return engine;
    });
    prepareEngineMock.mockImplementation(async (opts) => {
      onSourceClosed = opts.onSourceClosed;
      return prepared;
    });
    store.requestStartRecording(() => input);
    await vi.advanceTimersByTimeAsync(3000);
    await vi.advanceTimersByTimeAsync(700);

    expect(engine.stop).toHaveBeenCalledOnce();
    expect(store.getRecorderSnapshot()).toEqual({ status: "idle", countdown: null });
    expect(reportErrorMock).not.toHaveBeenCalled();
    expect(window.electronAPI.recordingFinalize).toHaveBeenCalledOnce();
  });

  it("an engine that fails during the countdown fails the start when it ends instead of recording", async () => {
    const prepared = fakePrepared();
    prepareEngineMock.mockImplementation(async (opts) => {
      // The screen capture ends before the take is set up (the cursor session still opens):
      // there is no take to stop yet, so this error used to be dropped.
      opts.onError?.(new Error("screen capture ended"));
      return prepared;
    });
    store.requestStartRecording(() => input);
    await vi.advanceTimersByTimeAsync(3000);
    await vi.advanceTimersByTimeAsync(0);

    expect(store.getRecorderSnapshot()).toEqual({ status: "idle", countdown: null });
    expect(prepared.begin).not.toHaveBeenCalled();
    expect(prepared.release).toHaveBeenCalledOnce();
    expect(window.electronAPI.recordingAbort).toHaveBeenCalledOnce();
    expect(window.electronAPI.recordingStop).toHaveBeenCalledOnce(); // undoes the hide
    expect(reportErrorMock).toHaveBeenCalledOnce();
    expect(reportErrorMock).toHaveBeenCalledWith(
      messages.record.errorStart,
      expect.any(Error),
      expect.objectContaining({ retry: expect.any(Function) }),
    );
  });

  it("a pause or resume that lands while the take is saving is ignored", async () => {
    let finishStop!: () => void;
    const engine = fakeEngine({ stop: vi.fn(() => new Promise<void>((r) => (finishStop = r))) });
    prepareEngineMock.mockResolvedValue(fakePrepared(engine));
    store.requestStartRecording(() => input);
    await vi.advanceTimersByTimeAsync(3000);
    store.pauseRecording();
    store.stopOrCancelRecording();
    expect(store.getRecorderSnapshot().status).toBe("finalizing");

    // The bar's Resume/Pause clicked just as the Stop shortcut fired: the engine is flushing.
    store.resumeRecording();
    store.pauseRecording();
    expect(engine.resume).not.toHaveBeenCalled();
    expect(engine.pause).toHaveBeenCalledOnce(); // the pause before the stop
    expect(store.getRecorderSnapshot().status).toBe("finalizing");

    finishStop();
    await vi.advanceTimersByTimeAsync(700);
    expect(store.getRecorderSnapshot()).toEqual({ status: "idle", countdown: null });
  });

  it("aborts the session, undoes the early window-hide, and returns to idle when the engine fails to start", async () => {
    prepareEngineMock.mockRejectedValue(new Error("getDisplayMedia denied"));

    store.requestStartRecording(() => input);
    await vi.advanceTimersByTimeAsync(3000);

    expect(window.electronAPI.recordingAbort).toHaveBeenCalledOnce();
    expect(window.electronAPI.recordingStop).toHaveBeenCalledOnce(); // undoes the hide
    // Idle (not a stuck "error" state) — the Start button is usable right away.
    expect(store.getRecorderSnapshot()).toEqual({ status: "idle", countdown: null });
  });

  it("goes back to idle, never 'starting', when the take's input cannot be resolved", async () => {
    const reports = vi.fn();
    window.electronAPI.reportRecorderPhase = reports;
    store.requestStartRecording(() => {
      throw new Error("startRecording: no source selected");
    });
    await vi.advanceTimersByTimeAsync(3000);

    // Idle is what tells main to take the countdown down, release Esc and reveal the app.
    expect(store.getRecorderSnapshot()).toEqual({ status: "idle", countdown: null });
    expect(reports).toHaveBeenLastCalledWith({ phase: "idle" });
    expect(reports).not.toHaveBeenCalledWith({ phase: "starting" });
    expect(window.electronAPI.recordingStart).not.toHaveBeenCalled();
    expect(prepareEngineMock).not.toHaveBeenCalled();
    expect(reportErrorMock).toHaveBeenCalledOnce();
  });

  it("starts the clock the moment the countdown ends when the take was acquired during it", async () => {
    const engine = fakeEngine();
    const prepared = fakePrepared(engine);
    prepareEngineMock.mockResolvedValue(prepared);
    store.requestStartRecording(() => input);

    await vi.advanceTimersByTimeAsync(2999);
    expect(store.getRecorderSnapshot()).toEqual({ status: "counting", countdown: 1 });
    expect(prepared.begin).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    // No timer step in between: acquired already, the take encodes at once.
    expect(store.getRecorderSnapshot().status).toBe("recording");
    expect(prepared.begin).toHaveBeenCalledOnce();
    // The bar leaves "Starting…" with the first tick, sent at once rather than 100 ms later.
    expect(window.electronAPI.recordingReportTick).toHaveBeenCalledWith(
      expect.objectContaining({ elapsedSeconds: 0, status: "recording" }),
    );
    const marks = vi.mocked(window.electronAPI.reportRecordTiming).mock.calls.map(([l]) => l);
    expect(marks).toContain("acquired during countdown");
    expect(marks.some((label) => label.startsWith("clock started at countdown end"))).toBe(true);

    await stopAndSettle();
  });

  it("writes no media before the countdown ends", async () => {
    const acquisition = pendingPrepare();
    const prepared = fakePrepared();
    store.requestStartRecording(() => input);
    await vi.advanceTimersByTimeAsync(0);
    acquisition.resolve(prepared);
    await vi.advanceTimersByTimeAsync(2000);

    // Nothing has begun encoding; a chunk would have nowhere to go.
    expect(prepared.begin).not.toHaveBeenCalled();
    acquisition.options().onChunk(new ArrayBuffer(4), 0);
    expect(window.electronAPI.recordingWrite).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1000);
    expect(prepared.begin).toHaveBeenCalledOnce();
    acquisition.options().onChunk(new ArrayBuffer(4), 0);
    expect(window.electronAPI.recordingWrite).toHaveBeenCalledOnce();

    await stopAndSettle();
  });

  it("waits for the app window to leave the screen before the take encodes", async () => {
    // The Record page's countdown: the app is on screen until the countdown ends.
    window.electronAPI.recordingHideMainWindow = vi.fn(async () => true);
    const prepared = fakePrepared();
    prepareEngineMock.mockResolvedValue(prepared);
    store.requestStartRecording(() => input);

    await vi.advanceTimersByTimeAsync(3000);
    expect(window.electronAPI.recordingHideMainWindow).toHaveBeenCalledOnce();
    expect(
      vi.mocked(window.electronAPI.recordingHideMainWindow).mock.invocationCallOrder[0],
    ).toBeLessThan(recordingStartMock.mock.invocationCallOrder[0]);
    expect(prepared.begin).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(store.WINDOW_HIDE_SETTLE_MS - 1);
    expect(prepared.begin).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(prepared.begin).toHaveBeenCalledOnce();
    expect(store.getRecorderSnapshot().status).toBe("recording");

    await stopAndSettle();
  });

  it("shows 'starting' when the acquisition is still running as the countdown ends", async () => {
    const acquisition = pendingPrepare();
    const prepared = fakePrepared();
    store.requestStartRecording(() => input);

    await vi.advanceTimersByTimeAsync(3000);
    expect(store.getRecorderSnapshot()).toEqual({ status: "starting", countdown: null });
    expect(window.electronAPI.recordingStart).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(400);
    acquisition.resolve(prepared);
    await vi.advanceTimersByTimeAsync(0);
    expect(prepared.begin).toHaveBeenCalledOnce();
    expect(store.getRecorderSnapshot().status).toBe("recording");

    await stopAndSettle();
  });

  it("cancelling during the countdown releases everything acquired for the take", async () => {
    const prepared = fakePrepared();
    prepareEngineMock.mockResolvedValue(prepared);
    store.requestStartRecording(() => input);
    await vi.advanceTimersByTimeAsync(1000);
    expect(prepareEngineMock).toHaveBeenCalledOnce();

    store.stopOrCancelRecording();
    await vi.advanceTimersByTimeAsync(0);

    expect(store.getRecorderSnapshot()).toEqual({ status: "idle", countdown: null });
    expect(prepared.release).toHaveBeenCalledOnce(); // screen, mic, encoder
    // The take's file goes, and with it main's cursor track for the session.
    expect(window.electronAPI.recordingAbort).toHaveBeenCalledWith(
      expect.stringMatching(/^session-/),
    );
    await vi.advanceTimersByTimeAsync(5000);
    expect(prepared.begin).not.toHaveBeenCalled();
    // The app was never hidden for this take: nothing to restore.
    expect(window.electronAPI.recordingStart).not.toHaveBeenCalled();
    expect(window.electronAPI.recordingStop).not.toHaveBeenCalled();
  });

  it("a cancel during the countdown releases an acquisition that finishes after it", async () => {
    const acquisition = pendingPrepare();
    const prepared = fakePrepared();
    store.requestStartRecording(() => input);
    await vi.advanceTimersByTimeAsync(1000);

    commands[0]("stop"); // Esc on the region, the bar, the stop shortcut
    acquisition.resolve(prepared);
    await vi.advanceTimersByTimeAsync(5000);

    expect(store.getRecorderSnapshot()).toEqual({ status: "idle", countdown: null });
    expect(prepared.release).toHaveBeenCalledOnce();
    expect(prepared.begin).not.toHaveBeenCalled();
    expect(window.electronAPI.recordingAbort).toHaveBeenCalledOnce();
    expect(reportErrorMock).not.toHaveBeenCalled();
  });

  it("an acquisition that fails during the countdown fails the start when it ends", async () => {
    const acquisition = pendingPrepare();
    store.requestStartRecording(() => input);
    await vi.advanceTimersByTimeAsync(1000);
    acquisition.reject(new Error("NotAllowedError"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(store.getRecorderSnapshot().status).toBe("counting");

    await vi.advanceTimersByTimeAsync(1000);
    expect(store.getRecorderSnapshot()).toEqual({ status: "idle", countdown: null });
    expect(reportErrorMock).toHaveBeenCalledWith(
      messages.record.errorStart,
      expect.any(Error),
      expect.objectContaining({ retry: expect.any(Function) }),
    );
    expect(window.electronAPI.recordingAbort).toHaveBeenCalledOnce();
    expect(window.electronAPI.recordingStop).toHaveBeenCalledOnce(); // undoes the hide
  });

  describe("countdown length setting", () => {
    // The settings broadcast the store follows (Settings → Recording → Countdown).
    const setCountdown = (seconds: unknown): void =>
      broadcastSettings({ recordingCountdownSeconds: seconds });
    afterEach(() => setCountdown(3));

    it("with 0 skips the counting state and the visible-wait and starts the engine at once", async () => {
      setCountdown(0);
      const reports = vi.fn();
      window.electronAPI.reportRecorderPhase = reports;
      window.electronAPI.waitForCountdownVisible = vi.fn(() => new Promise<void>(() => {}));
      prepareEngineMock.mockImplementation(async () => {
        callOrder.push("prepareEngine");
        return fakePrepared();
      });

      store.requestStartRecording(() => input);

      // No "counting" at any point, and nothing was waited for: already acquiring.
      expect(store.getRecorderSnapshot()).toEqual({ status: "starting", countdown: null });
      expect(window.electronAPI.waitForCountdownVisible).not.toHaveBeenCalled();
      expect(window.electronAPI.recordingStart).toHaveBeenCalledWith(
        expect.objectContaining({ sourceId: "screen:1" }),
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(store.getRecorderSnapshot().status).toBe("recording");
      expect(callOrder).toEqual(["recordingStart", "recordingCreate", "prepareEngine", "begin"]);
      expect(reports.mock.calls.map(([report]) => report)).toEqual([{ phase: "starting" }]);

      await stopAndSettle();
    });

    it("with skipCountdown and 3 s set, starts at once: no counting, no visible-wait", async () => {
      setCountdown(3);
      const reports = vi.fn();
      window.electronAPI.reportRecorderPhase = reports;
      window.electronAPI.waitForCountdownVisible = vi.fn(() => new Promise<void>(() => {}));
      prepareEngineMock.mockImplementation(async () => {
        callOrder.push("prepareEngine");
        return fakePrepared();
      });

      store.requestStartRecording(() => input, { skipCountdown: true });

      expect(store.getRecorderSnapshot()).toEqual({ status: "starting", countdown: null });
      expect(window.electronAPI.waitForCountdownVisible).not.toHaveBeenCalled();
      expect(window.electronAPI.recordingStart).toHaveBeenCalledWith(
        expect.objectContaining({ sourceId: "screen:1" }),
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(store.getRecorderSnapshot().status).toBe("recording");
      expect(reports.mock.calls.map(([report]) => report)).toEqual([{ phase: "starting" }]);

      await stopAndSettle();
    });

    it("skipCountdown applies to that one request: the next plain start counts again", async () => {
      setCountdown(3);
      prepareEngineMock.mockImplementation(async () => fakePrepared());
      store.requestStartRecording(() => input, { skipCountdown: true });
      await vi.advanceTimersByTimeAsync(0);
      await stopAndSettle();

      store.requestStartRecording(() => input);

      expect(store.getRecorderSnapshot()).toEqual({ status: "counting", countdown: 3 });
      store.stopOrCancelRecording();
    });

    it("with 0 resolves the input at once, and a throw goes back to idle without starting", () => {
      setCountdown(0);
      const reports = vi.fn();
      window.electronAPI.reportRecorderPhase = reports;
      store.requestStartRecording(() => {
        throw new Error("no source selected");
      });

      expect(store.getRecorderSnapshot()).toEqual({ status: "idle", countdown: null });
      // Main is told the start is dead, so a hidden app is not left waiting for it.
      expect(reports.mock.calls.map(([report]) => report)).toEqual([{ phase: "idle" }]);
      expect(reportErrorMock).toHaveBeenCalledOnce();
      expect(window.electronAPI.recordingStart).not.toHaveBeenCalled();
      expect(prepareEngineMock).not.toHaveBeenCalled();
    });

    it("with 5 counts 5 → 1 and starts after five seconds", async () => {
      setCountdown(5);
      store.requestStartRecording(() => input);
      expect(store.getRecorderSnapshot()).toEqual({ status: "counting", countdown: 5 });

      for (const expected of [4, 3, 2, 1]) {
        await vi.advanceTimersByTimeAsync(1000);
        expect(store.getRecorderSnapshot()).toEqual({ status: "counting", countdown: expected });
      }
      expect(window.electronAPI.recordingStart).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1000);
      expect(store.getRecorderSnapshot().status).toBe("recording");

      await stopAndSettle();
    });

    it("reads the length when the start is requested, so a change applies to the next take", async () => {
      setCountdown(5);
      setCountdown(0);
      store.requestStartRecording(() => input);
      expect(store.getRecorderSnapshot().status).toBe("starting");
      await vi.advanceTimersByTimeAsync(0);
      await stopAndSettle();

      setCountdown(3);
      store.requestStartRecording(() => input);
      expect(store.getRecorderSnapshot()).toEqual({ status: "counting", countdown: 3 });
      store.stopOrCancelRecording();
    });

    it("a broadcast that lands before the first read finishes wins over the read", async () => {
      // The window loads again: its first read is held back while a newer broadcast arrives.
      resetSettingsStoreForTests();
      const late = installSettingsIpc(STUB_SETTINGS as unknown as AppSettings, {
        deferRead: true,
      });
      void loadSettings();
      late.broadcast({ ...STUB_SETTINGS, recordingCountdownSeconds: 5 } as unknown as AppSettings);
      late.resolveRead({
        ...STUB_SETTINGS,
        recordingCountdownSeconds: 0,
      } as unknown as AppSettings);
      await vi.advanceTimersByTimeAsync(0);

      store.requestStartRecording(() => input);

      expect(store.getRecorderSnapshot()).toEqual({ status: "counting", countdown: 5 });
      store.stopOrCancelRecording();
    });

    it("falls back to 3 for a value that is not an offered length", () => {
      setCountdown(7);
      store.requestStartRecording(() => input);
      expect(store.getRecorderSnapshot()).toEqual({ status: "counting", countdown: 3 });
      store.stopOrCancelRecording();
    });
  });

  it("ignores a second start request while one is already in progress", async () => {
    store.requestStartRecording(() => input);
    store.requestStartRecording(() => input); // must no-op — already counting

    await vi.advanceTimersByTimeAsync(3000);
    expect(window.electronAPI.recordingCreate).toHaveBeenCalledOnce();

    await stopAndSettle();
  });
});

/** Drives an active recording back to idle so the next test starts clean. */
async function stopAndSettle(): Promise<void> {
  store.stopOrCancelRecording();
  await vi.advanceTimersByTimeAsync(700);
}

describe("recorder-store live settings", () => {
  const settingsListeners = new Set<(settings: RecordingSettings) => void>();
  const updateSettings = vi.fn();
  const base: RecordingSettings = {
    selectedSource: null,
    selectedMicrophone: { deviceId: "mic-1", label: "Mic" },
    isMicrophoneEnabled: true,
    isSystemAudioEnabled: false,
    isCameraEnabled: false,
    area: null,
  };
  /** An app-settings broadcast whose `audio` is the defaults patched; the rest is irrelevant here. */
  const broadcastAudio = (patch: Partial<AudioSettings>): void =>
    broadcastSettings({ audio: { ...DEFAULT_AUDIO_SETTINGS, ...patch } });
  const broadcast = (patch: Partial<RecordingSettings>): void => {
    for (const listener of settingsListeners) listener({ ...base, ...patch });
  };

  beforeEach(() => {
    vi.useFakeTimers();
    settingsListeners.clear();
    updateSettings.mockClear();
    window.electronAPI.updateRecordingSettings = updateSettings;
    window.electronAPI.onRecordingSettingsChanged = vi.fn((listener) => {
      settingsListeners.add(listener);
      return () => settingsListeners.delete(listener);
    });
    window.electronAPI.recordingWrite = vi.fn();
    window.electronAPI.recordingFinalize = vi.fn(async () => RECORDING);
    window.electronAPI.recordingAbort = vi.fn(async () => {});
    window.electronAPI.recordingReportTick = vi.fn();
    prepareEngineMock.mockReset();
    expect(store.getRecorderSnapshot()).toEqual({ status: "idle", countdown: null });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function startWith(engine: EngineHandle, over: Partial<StartInput> = {}): Promise<void> {
    prepareEngineMock.mockResolvedValue(fakePrepared(engine));
    store.requestStartRecording(() => ({ ...input, ...over }));
    await vi.advanceTimersByTimeAsync(3000);
    expect(store.getRecorderSnapshot().status).toBe("recording");
  }

  it("forwards mic and system-audio changes to the engine during a take", async () => {
    const engine = fakeEngine();
    await startWith(engine);

    broadcast({ isMicrophoneEnabled: false });
    await vi.advanceTimersByTimeAsync(0);
    broadcast({ isMicrophoneEnabled: false, isSystemAudioEnabled: true });
    await vi.advanceTimersByTimeAsync(0);

    expect(engine.setMicrophoneEnabled).toHaveBeenCalledTimes(1);
    expect(engine.setMicrophoneEnabled).toHaveBeenCalledWith(false, "mic-1");
    expect(engine.setSystemAudioEnabled).toHaveBeenCalledTimes(1);
    expect(engine.setSystemAudioEnabled).toHaveBeenCalledWith(true);
    expect(updateSettings).not.toHaveBeenCalled();

    await stopAndSettle();
  });

  it("writes the mic back to off when a late acquisition is unavailable", async () => {
    const engine = fakeEngine({ setMicrophoneEnabled: vi.fn(async () => "unavailable" as const) });
    await startWith(engine, { microphoneDeviceId: null });

    broadcast({ isMicrophoneEnabled: true });
    await vi.advanceTimersByTimeAsync(0);

    expect(engine.setMicrophoneEnabled).toHaveBeenCalledWith(true, "mic-1");
    expect(updateSettings).toHaveBeenCalledWith({ isMicrophoneEnabled: false });

    await stopAndSettle();
  });

  it("writes system audio back to off when there is no loopback track", async () => {
    const engine = fakeEngine({
      hasSystemAudio: false,
      setSystemAudioEnabled: vi.fn(() => "unavailable" as const),
    });
    await startWith(engine);

    broadcast({ isSystemAudioEnabled: true });
    await vi.advanceTimersByTimeAsync(0);

    expect(updateSettings).toHaveBeenCalledWith({ isSystemAudioEnabled: false });
    await stopAndSettle();
  });

  it("corrects a system-audio 'on' setting at start when the take has no loopback", async () => {
    await startWith(fakeEngine({ hasSystemAudio: false }), { systemAudio: true });
    expect(updateSettings).toHaveBeenCalledWith({ isSystemAudioEnabled: false });
    await stopAndSettle();
  });

  it("reports loopback availability in the tick", async () => {
    await startWith(fakeEngine({ hasSystemAudio: false }));
    await vi.advanceTimersByTimeAsync(100);
    expect(window.electronAPI.recordingReportTick).toHaveBeenCalledWith(
      expect.objectContaining({ systemAudioAvailable: false }),
    );
    await stopAndSettle();
  });

  it("hands the engine the audio settings the take starts with", async () => {
    const audio = { ...DEFAULT_AUDIO_SETTINGS, micLevel: 70, noiseSuppression: false };
    await startWith(fakeEngine(), { audio });
    expect(prepareEngineMock).toHaveBeenCalledWith(expect.objectContaining({ audio }));
    await stopAndSettle();
  });

  it("forwards only the audio settings that changed during a take", async () => {
    const engine = fakeEngine();
    await startWith(engine);

    broadcastAudio({}); // nothing differs from the start
    broadcastAudio({ micLevel: 60 });
    broadcastAudio({ micLevel: 60, noiseSuppression: false });
    broadcastAudio({ micLevel: 60, noiseSuppression: false, systemAudioVolume: 30 });
    broadcastAudio({
      micLevel: 60,
      noiseSuppression: false,
      systemAudioVolume: 30,
      duckSystemAudioWhileTalking: true,
    });
    await vi.advanceTimersByTimeAsync(0);

    expect(engine.setMicLevel).toHaveBeenCalledTimes(1);
    expect(engine.setMicLevel).toHaveBeenCalledWith(60);
    expect(engine.setNoiseSuppression).toHaveBeenCalledTimes(1);
    expect(engine.setNoiseSuppression).toHaveBeenCalledWith(false);
    expect(engine.setSystemAudioVolume).toHaveBeenCalledTimes(1);
    expect(engine.setSystemAudioVolume).toHaveBeenCalledWith(30);
    expect(engine.setDucking).toHaveBeenCalledTimes(1);
    expect(engine.setDucking).toHaveBeenCalledWith(true);
    await stopAndSettle();
  });

  it("applies audio changes in the order they were made", async () => {
    const order: string[] = [];
    let releaseNoise!: () => void;
    const engine = fakeEngine({
      setNoiseSuppression: vi.fn(async () => {
        order.push("noise");
        await new Promise<void>((resolve) => (releaseNoise = resolve));
        return "ok" as const;
      }),
      setMicLevel: vi.fn(() => void order.push("level")),
    });
    await startWith(engine);

    broadcastAudio({ noiseSuppression: false });
    broadcastAudio({ noiseSuppression: false, micLevel: 50 });
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual(["noise"]); // the level waits for the slow constraint
    releaseNoise();
    await vi.advanceTimersByTimeAsync(0);
    expect(order).toEqual(["noise", "level"]);
    await stopAndSettle();
  });

  describe("mic levels for the settings meter", () => {
    let listeningCallbacks: Array<(listening: boolean) => void>;
    let report: ReturnType<typeof vi.fn<(levels: number[]) => void>>;
    let queried: boolean;
    beforeEach(() => {
      listeningCallbacks = [];
      queried = false;
      report = vi.fn<(levels: number[]) => void>();
      window.electronAPI.recordingReportMicLevels = report;
      window.electronAPI.getMicLevelsListening = vi.fn(async () => queried);
      window.electronAPI.onMicLevelsListening = vi.fn((callback) => {
        listeningCallbacks.push(callback);
        return () => {
          listeningCallbacks = listeningCallbacks.filter((c) => c !== callback);
        };
      });
    });

    it("keeps the bars out of the activity tick and sends nothing while nobody listens", async () => {
      const engine = fakeEngine({ readMicLevels: vi.fn(() => [0.123, 0.4, 0.5, 0.6, 0.789]) });
      await startWith(engine);
      await vi.advanceTimersByTimeAsync(300);
      expect(report).not.toHaveBeenCalled();
      expect(engine.readMicLevels).not.toHaveBeenCalled();
      for (const [tick] of vi.mocked(window.electronAPI.recordingReportTick).mock.calls) {
        expect(tick).not.toHaveProperty("micLevels");
      }
      await stopAndSettle();
    });

    it("sends rounded bars while a window listens, zeros while paused, and stops when it leaves", async () => {
      const engine = fakeEngine({ readMicLevels: vi.fn(() => [0.123, 0.4, 0.5, 0.6, 0.789]) });
      await startWith(engine);
      for (const callback of listeningCallbacks) callback(true);
      await vi.advanceTimersByTimeAsync(100);
      expect(report).toHaveBeenLastCalledWith([0.12, 0.4, 0.5, 0.6, 0.79]);

      store.pauseRecording();
      await vi.advanceTimersByTimeAsync(100);
      expect(report).toHaveBeenLastCalledWith([0, 0, 0, 0, 0]);
      store.resumeRecording();

      for (const callback of listeningCallbacks) callback(false);
      report.mockClear();
      await vi.advanceTimersByTimeAsync(300);
      expect(report).not.toHaveBeenCalled();
      await stopAndSettle();
    });

    it("learns about a window that was already listening when the take started", async () => {
      queried = true;
      await startWith(fakeEngine({ readMicLevels: vi.fn(() => [0.5, 0.5, 0.5, 0.5, 0.5]) }));
      await vi.advanceTimersByTimeAsync(100);
      expect(report).toHaveBeenCalled();
      await stopAndSettle();
    });

    it("stops listening for listeners when the take ends", async () => {
      await startWith(fakeEngine());
      expect(listeningCallbacks).toHaveLength(1);
      await stopAndSettle();
      expect(listeningCallbacks).toHaveLength(0);
    });
  });

  describe("noise suppression the device could not apply", () => {
    const updateAppSettings = vi.fn(async (_patch: unknown) => ({}) as never);
    beforeEach(() => {
      updateAppSettings.mockClear();
      window.electronAPI.updateSettings = updateAppSettings;
    });

    it("writes the value actually in effect back to the settings, so the UI never lies", async () => {
      const engine = fakeEngine({ setNoiseSuppression: vi.fn(async () => "unavailable" as const) });
      await startWith(engine, { audio: { ...DEFAULT_AUDIO_SETTINGS, micLevel: 80 } });

      broadcastAudio({ micLevel: 80, noiseSuppression: false });
      await vi.advanceTimersByTimeAsync(0);
      expect(engine.setNoiseSuppression).toHaveBeenCalledWith(false);
      expect(updateAppSettings).toHaveBeenCalledWith({
        audio: expect.objectContaining({ micLevel: 80, noiseSuppression: true }),
      });
      await stopAndSettle();
    });

    it("leaves the setting alone when the engine applied it", async () => {
      const engine = fakeEngine();
      await startWith(engine);
      broadcastAudio({ noiseSuppression: false });
      await vi.advanceTimersByTimeAsync(0);
      expect(updateAppSettings).not.toHaveBeenCalled();
      await stopAndSettle();
    });

    it("only the latest request writes back, so a newer choice is not overwritten", async () => {
      let rejectFirst!: () => void;
      const setNoiseSuppression = vi
        .fn<EngineHandle["setNoiseSuppression"]>()
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              rejectFirst = () => resolve("unavailable");
            }),
        )
        .mockResolvedValue("ok");
      await startWith(fakeEngine({ setNoiseSuppression }));
      broadcastAudio({ noiseSuppression: false });
      await vi.advanceTimersByTimeAsync(0);
      broadcastAudio({ noiseSuppression: true });
      broadcastAudio({ noiseSuppression: false });
      rejectFirst();
      await vi.advanceTimersByTimeAsync(0);
      expect(updateAppSettings).not.toHaveBeenCalled();
      await stopAndSettle();
    });
  });

  describe("changes made while the engine is still acquiring", () => {
    it("applies the latest audio settings once the engine exists", async () => {
      const acquisition = pendingPrepare();
      store.requestStartRecording(() => input);
      await vi.advanceTimersByTimeAsync(3000);
      expect(store.getRecorderSnapshot().status).toBe("starting");

      broadcastAudio({ micLevel: 40 });
      broadcastAudio({ micLevel: 60, systemAudioVolume: 30 });
      const engine = fakeEngine();
      acquisition.resolve(fakePrepared(engine));
      await vi.advanceTimersByTimeAsync(0);

      expect(store.getRecorderSnapshot().status).toBe("recording");
      expect(engine.setMicLevel).toHaveBeenCalledTimes(1);
      expect(engine.setMicLevel).toHaveBeenCalledWith(60);
      expect(engine.setSystemAudioVolume).toHaveBeenCalledWith(30);
      await stopAndSettle();
    });

    it("applies nothing when the settings did not move meanwhile", async () => {
      const acquisition = pendingPrepare();
      store.requestStartRecording(() => input);
      await vi.advanceTimersByTimeAsync(3000);
      broadcastAudio({});
      const engine = fakeEngine();
      acquisition.resolve(fakePrepared(engine));
      await vi.advanceTimersByTimeAsync(0);
      expect(engine.setMicLevel).not.toHaveBeenCalled();
      await stopAndSettle();
    });

    it("stops listening when the start is cancelled", async () => {
      pendingPrepare();
      store.requestStartRecording(() => input);
      await vi.advanceTimersByTimeAsync(3000);
      expect(settingsSubscriberCount()).toBe(1);
      store.stopOrCancelRecording();
      expect(settingsSubscriberCount()).toBe(0);
    });

    it("stops listening when the start fails", async () => {
      prepareEngineMock.mockRejectedValue(new Error("no screen"));
      store.requestStartRecording(() => input);
      await vi.advanceTimersByTimeAsync(3000);
      expect(store.getRecorderSnapshot().status).toBe("idle");
      expect(settingsSubscriberCount()).toBe(0);
    });
  });

  describe("settings changed during the countdown", () => {
    it("reach the prepared engine before the take begins", async () => {
      const engine = fakeEngine();
      const prepared = fakePrepared(engine);
      prepareEngineMock.mockResolvedValue(prepared);
      store.requestStartRecording(() => input);
      await vi.advanceTimersByTimeAsync(1000);

      broadcastAudio({ micLevel: 40, duckSystemAudioWhileTalking: true });
      broadcast({ isSystemAudioEnabled: true });
      await vi.advanceTimersByTimeAsync(0);

      expect(store.getRecorderSnapshot().status).toBe("counting");
      expect(prepared.begin).not.toHaveBeenCalled();
      expect(engine.setMicLevel).toHaveBeenCalledWith(40);
      expect(engine.setDucking).toHaveBeenCalledWith(true);
      expect(engine.setSystemAudioEnabled).toHaveBeenCalledWith(true);

      await vi.advanceTimersByTimeAsync(2000);
      expect(prepared.begin).toHaveBeenCalledOnce();
      // Still the same acquisition, and the forwarder stays with the take.
      expect(prepareEngineMock).toHaveBeenCalledOnce();
      broadcastAudio({ micLevel: 20, duckSystemAudioWhileTalking: true });
      await vi.advanceTimersByTimeAsync(0);
      expect(engine.setMicLevel).toHaveBeenLastCalledWith(20);
      await stopAndSettle();
    });

    it("a mic turned off in the input is muted on the prepared engine, not acquired again", async () => {
      // No broadcast reached the forwarder (the toggle came before it existed): the input
      // resolved when the countdown ends still carries it.
      let current: StartInput = input;
      const engine = fakeEngine();
      prepareEngineMock.mockResolvedValue(fakePrepared(engine));
      store.requestStartRecording(() => current);
      await vi.advanceTimersByTimeAsync(1000);
      current = { ...input, microphoneDeviceId: null, systemAudio: true };

      await vi.advanceTimersByTimeAsync(2000);

      expect(prepareEngineMock).toHaveBeenCalledOnce();
      expect(engine.setMicrophoneEnabled).toHaveBeenCalledWith(false, null);
      expect(engine.setSystemAudioEnabled).toHaveBeenCalledWith(true);
      expect(store.getRecorderSnapshot().status).toBe("recording");
      await stopAndSettle();
    });

    it("switching to another mic acquires the take again", async () => {
      let current: StartInput = input;
      const early = fakePrepared();
      prepareEngineMock.mockResolvedValueOnce(early).mockResolvedValueOnce(fakePrepared());
      store.requestStartRecording(() => current);
      await vi.advanceTimersByTimeAsync(1000);
      current = { ...input, microphoneDeviceId: "mic-2" };

      await vi.advanceTimersByTimeAsync(2000);

      expect(prepareEngineMock).toHaveBeenCalledTimes(2);
      expect(prepareEngineMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ microphoneDeviceId: "mic-2" }),
      );
      expect(early.release).toHaveBeenCalledOnce();
      await stopAndSettle();
    });

    it("a cancel during the countdown stops every settings listener", async () => {
      prepareEngineMock.mockResolvedValue(fakePrepared());
      store.requestStartRecording(() => input);
      await vi.advanceTimersByTimeAsync(1000);
      expect(settingsSubscriberCount()).toBe(1);
      expect(settingsListeners.size).toBe(1);

      store.stopOrCancelRecording();

      expect(settingsSubscriberCount()).toBe(0);
      expect(settingsListeners.size).toBe(0);
    });
  });

  it("stops forwarding once the take ends", async () => {
    const engine = fakeEngine();
    await startWith(engine);
    await stopAndSettle();

    expect(settingsListeners.size).toBe(0);
    expect(settingsSubscriberCount()).toBe(0);
    broadcastAudio({ micLevel: 10 });
    expect(engine.setMicLevel).not.toHaveBeenCalled();
    broadcast({ isMicrophoneEnabled: false });
    expect(engine.setMicrophoneEnabled).not.toHaveBeenCalled();
  });

  describe("the webcam track (features/webcam)", () => {
    const bubble = {
      shape: "circle" as const,
      cornerRadius: 0.18,
      size: 240,
      mirrored: true,
      framing: { enabled: false, zoom: 1, x: 0, y: 0 },
    };
    const webcam = { deviceId: "cam-1", lines: 720, bubble };
    const createCalls = (): unknown[][] => recordingCreateMock.mock.calls as unknown[][];
    const webcamHandle = (over: Partial<NonNullable<EngineHandle["webcam"]>> = {}) => ({
      firstMediaTimestamp: Promise.resolve({ rendererMs: 3020.5, quality: "exact" as const }),
      startTimesAfterStop: async () => ({
        screen: { rendererMs: 3000, quality: "exact" as const },
        webcam: { rendererMs: 3020.5, quality: "exact" as const },
      }),
      size: { width: 1280, height: 720 },
      isUsable: () => true,
      ...over,
    });
    const finalizeMeta = () =>
      vi.mocked(window.electronAPI.recordingFinalize).mock.calls.at(-1)![1];

    afterEach(() => {
      for (const toast of getToasts()) dismissToast(toast.id);
    });
    beforeEach(() => {
      recordingCreateMock.mockClear();
      // Main saves the webcam it was sent a usable meta for, as the writer does.
      window.electronAPI.recordingFinalize = vi.fn(async (_id, meta) => ({
        ...RECORDING,
        webcam: meta.webcam ?? null,
      }));
    });

    it("opens a webcam writer session beside the screen's and hands the engine the camera", async () => {
      await startWith(fakeEngine(), { webcam });
      const [screen, second] = createCalls();
      // Both are a take's sessions, said explicitly (an export's say "export").
      expect(screen).toEqual([expect.stringMatching(/^session-/), "recording"]);
      expect(second).toEqual([screen![0], "webcam"]);
      expect(prepareEngineMock.mock.calls.at(-1)![0].webcam).toEqual({
        deviceId: "cam-1",
        lines: 720,
      });
      await stopAndSettle();
    });

    it("opens no webcam session and no camera with the camera off", async () => {
      await startWith(fakeEngine());
      expect(createCalls()).toHaveLength(1);
      expect(prepareEngineMock.mock.calls.at(-1)![0].webcam).toBeNull();
      await stopAndSettle();
    });

    it("keeps a camera started off available for a later on, creating its writer once", async () => {
      const engine = fakeEngine({
        turnWebcamOn: vi.fn(async () => "ok" as const),
        turnWebcamOff: vi.fn(() => true),
      });
      await startWith(engine, { webcam: null, webcamWhenEnabled: webcam });
      const options = prepareEngineMock.mock.calls.at(-1)![0];
      expect(createCalls()).toHaveLength(1);
      expect(options.webcamWhenEnabled).toEqual(webcam);
      broadcast({ isCameraEnabled: true });
      await vi.waitFor(() => expect(engine.turnWebcamOn).toHaveBeenCalledOnce());
      await expect(options.onWebcamStart!()).resolves.toBe(true);
      await expect(options.onWebcamStart!()).resolves.toBe(true);
      expect(createCalls()).toHaveLength(2);
      expect(createCalls()[1]).toEqual([createCalls()[0]![0], "webcam"]);
      broadcast({ isCameraEnabled: false });
      broadcast({ isCameraEnabled: true });
      await vi.waitFor(() => expect(engine.turnWebcamOn).toHaveBeenCalledTimes(2));
      await stopAndSettle();
    });

    it("writes a failed late camera activation back to off", async () => {
      const engine = fakeEngine();
      await startWith(engine, { webcam: null, webcamWhenEnabled: webcam });
      broadcast({ isCameraEnabled: true });
      await vi.waitFor(() =>
        expect(window.electronAPI.updateRecordingSettings).toHaveBeenCalledWith({
          isCameraEnabled: false,
        }),
      );
      await stopAndSettle();
    });

    it("lets the camera be enabled again when the failed activation created no webcam file", async () => {
      const answers: Array<"ok" | "unavailable"> = ["unavailable", "ok"];
      const engine = fakeEngine({
        turnWebcamOn: vi.fn(async () => answers.shift() ?? "unavailable"),
      });
      await startWith(engine, { webcam: null, webcamWhenEnabled: webcam });
      broadcast({ isCameraEnabled: true });
      await vi.waitFor(() => expect(engine.turnWebcamOn).toHaveBeenCalledOnce());
      // No file was created, so the single-file rule does not apply: a later on may record.
      broadcast({ isCameraEnabled: true });
      await vi.waitFor(() => expect(engine.turnWebcamOn).toHaveBeenCalledTimes(2));
      expect(engine.hasWebcamFile()).toBe(false);
      await stopAndSettle();
    });

    it("retries the webcam writer after a failed late activation", async () => {
      const engine = fakeEngine({ turnWebcamOn: vi.fn(async () => "ok" as const) });
      await startWith(engine, { webcam: null, webcamWhenEnabled: webcam });
      const options = prepareEngineMock.mock.calls.at(-1)![0];
      recordingCreateMock
        .mockRejectedValueOnce(new Error("writer busy"))
        .mockResolvedValueOnce({ tempPath: "/tmp/s" });
      await expect(options.onWebcamStart!()).resolves.toBe(false);
      // The failure is not cached: a later camera-on creates the writer.
      await expect(options.onWebcamStart!()).resolves.toBe(true);
      expect(createCalls().filter((call) => call[1] === "webcam")).toHaveLength(2);
      await stopAndSettle();
    });

    it("does not turn the camera off during the countdown when it is toggled off and on", async () => {
      const engine = fakeEngine({ webcam: webcamHandle() });
      prepareEngineMock.mockResolvedValue(fakePrepared(engine));
      store.requestStartRecording(() => ({ ...input, webcam }));
      await vi.advanceTimersByTimeAsync(1000);
      broadcast({ isCameraEnabled: false });
      broadcast({ isCameraEnabled: true });
      // The take reacquires with the camera on; nothing forced the setting off.
      expect(window.electronAPI.updateRecordingSettings).not.toHaveBeenCalledWith({
        isCameraEnabled: false,
      });
      await vi.advanceTimersByTimeAsync(2000);
      expect(store.getRecorderSnapshot().status).toBe("recording");
      await stopAndSettle();
    });

    it("writes the webcam's chunks to its own session once the take has begun", async () => {
      await startWith(fakeEngine(), { webcam });
      const id = createCalls()[0]![0];
      const data = new ArrayBuffer(2);
      prepareEngineMock.mock.calls.at(-1)![0].onWebcamChunk!(data, 9);
      expect(window.electronAPI.recordingWrite).toHaveBeenCalledWith(id, data, 9, "webcam");
      await stopAndSettle();
    });

    it("finalizes with the webcam's start offset against the screen, its size and the bubble", async () => {
      const engine = fakeEngine({ webcam: webcamHandle() });
      await startWith(engine, { webcam });
      await stopAndSettle();
      expect(finalizeMeta().webcam).toEqual({
        startOffsetMs: 20.5,
        offsetQuality: "exact",
        width: 1280,
        height: 720,
        fps: 30,
        recordedLayout: bubble,
      });
    });

    it("marks the offset estimated when either first-media timestamp is, even after stop", async () => {
      const engine = fakeEngine({
        webcam: webcamHandle({
          startTimesAfterStop: async () => ({
            screen: { rendererMs: 3000, quality: "estimated" as const },
            webcam: { rendererMs: 3020.5, quality: "exact" as const },
          }),
        }),
      });
      await startWith(engine, { webcam });
      await stopAndSettle();
      expect(finalizeMeta().webcam).toMatchObject({ offsetQuality: "estimated" });
    });

    it("finalizes without a webcam when its file is unusable or it never opened", async () => {
      await startWith(fakeEngine({ webcam: webcamHandle({ isUsable: () => false }) }), {
        webcam,
      });
      await stopAndSettle();
      expect(finalizeMeta().webcam).toBeNull();

      await startWith(fakeEngine({ webcam: null }), { webcam });
      await stopAndSettle();
      expect(finalizeMeta().webcam).toBeNull();
    });

    describe("a webcam file that did not make it into the recording (the face may be in no file)", () => {
      it("tells the user once the take is saved, which keeps the screen", async () => {
        await startWith(fakeEngine({ webcam: webcamHandle({ isUsable: () => false }) }), {
          webcam,
        });
        expect(getToasts()).toEqual([]); // the app is hidden during the take
        await stopAndSettle();
        expect(window.electronAPI.recordingFinalize).toHaveBeenCalledOnce();
        expect(getToasts().map((t) => t.message)).toEqual([messages.record.webcamNotSaved]);
        dismissToast(getToasts()[0]!.id);
      });

      it("also when main could not place a webcam the renderer finalized", async () => {
        window.electronAPI.recordingFinalize = vi.fn(async () => RECORDING);
        await startWith(fakeEngine({ webcam: webcamHandle() }), { webcam });
        await stopAndSettle();
        expect(getToasts().map((t) => t.message)).toEqual([messages.record.webcamNotSaved]);
        dismissToast(getToasts()[0]!.id);
      });

      it("says nothing for a saved webcam, or a take that recorded none", async () => {
        await startWith(fakeEngine({ webcam: webcamHandle() }), { webcam });
        await stopAndSettle();
        await startWith(fakeEngine());
        await stopAndSettle();
        expect(getToasts()).toEqual([]);
      });
    });

    it("a webcam session that cannot be created leaves the take without a webcam", async () => {
      recordingCreateMock.mockImplementation(async (...args: unknown[]) => {
        if (args[1] === "webcam") throw new Error("EACCES");
        return { tempPath: "/tmp/s" };
      });
      try {
        await startWith(fakeEngine(), { webcam });
        expect(prepareEngineMock.mock.calls.at(-1)![0].webcam).toBeNull();
        await stopAndSettle();
      } finally {
        recordingCreateMock.mockImplementation(async () => {
          callOrder.push("recordingCreate");
          return { tempPath: "/tmp/s" };
        });
      }
    });

    it("turning the camera off mid-take ends the webcam file, and the take goes on", async () => {
      const engine = fakeEngine({ webcam: webcamHandle() });
      await startWith(engine, { webcam });
      broadcast({ isCameraEnabled: true });
      expect(engine.endWebcam).not.toHaveBeenCalled();
      broadcast({ isCameraEnabled: false });
      broadcast({ isCameraEnabled: false });
      expect(engine.endWebcam).toHaveBeenCalledOnce();
      expect(store.getRecorderSnapshot().status).toBe("recording");
      await stopAndSettle();
    });

    describe("the camera turned off and on mid-take, the file kept running", () => {
      /** An engine that keeps the file through a camera-off gap (it has a relay). */
      const relayEngine = (on: () => Promise<"ok" | "unavailable"> = async () => "ok") =>
        fakeEngine({
          webcam: webcamHandle(),
          turnWebcamOff: vi.fn(() => true),
          turnWebcamOn: vi.fn(on),
        });

      it("off keeps the webcam file; on feeds it again", async () => {
        const engine = relayEngine();
        await startWith(engine, { webcam });
        broadcast({ isCameraEnabled: true });
        broadcast({ isCameraEnabled: false });
        expect(engine.turnWebcamOff).toHaveBeenCalledOnce();
        expect(engine.endWebcam).not.toHaveBeenCalled();
        broadcast({ isCameraEnabled: true });
        await vi.advanceTimersByTimeAsync(0);
        expect(engine.turnWebcamOn).toHaveBeenCalledOnce();
        await stopAndSettle();
      });

      it("finalizes each off period as a gap, in screen ms", async () => {
        const engine = relayEngine();
        await startWith(engine, { webcam });
        await vi.advanceTimersByTimeAsync(2000);
        broadcast({ isCameraEnabled: false });
        await vi.advanceTimersByTimeAsync(3000);
        broadcast({ isCameraEnabled: true });
        await vi.advanceTimersByTimeAsync(1000);
        await stopAndSettle();
        const gaps = finalizeMeta().webcam?.gaps;
        expect(gaps).toHaveLength(1);
        expect(gaps![0]!.endMs - gaps![0]!.startMs).toBeCloseTo(3000, -1);
        // Off 2 s into the take: on the take's own timeline, not the wall clock's.
        expect(gaps![0]!.startMs).toBeGreaterThanOrEqual(2000);
        expect(gaps![0]!.endMs).toBeLessThan(finalizeMeta().durationMs);
      });

      it("a camera still off at the stop is a trailing gap, closed at the take's end", async () => {
        const engine = relayEngine();
        await startWith(engine, { webcam });
        await vi.advanceTimersByTimeAsync(1000);
        broadcast({ isCameraEnabled: false });
        await vi.advanceTimersByTimeAsync(2000);
        await stopAndSettle();
        const meta = finalizeMeta();
        const gap = meta.webcam!.gaps![0]!;
        expect(gap.endMs).toBe(meta.durationMs);
        expect(gap.endMs - gap.startMs).toBeCloseTo(2000, -1);
      });

      it("sends no gaps for a take whose camera stayed on", async () => {
        await startWith(relayEngine(), { webcam });
        await stopAndSettle();
        expect(finalizeMeta().webcam).not.toHaveProperty("gaps");
      });

      it("a camera that cannot be opened again ends the gap there and tells the user after", async () => {
        const engine = relayEngine(async () => "unavailable");
        await startWith(engine, { webcam });
        await vi.advanceTimersByTimeAsync(1000);
        broadcast({ isCameraEnabled: false });
        await vi.advanceTimersByTimeAsync(1000);
        broadcast({ isCameraEnabled: true });
        await vi.advanceTimersByTimeAsync(0);
        // The take records no more webcam: off and on again leave the file alone.
        broadcast({ isCameraEnabled: false });
        broadcast({ isCameraEnabled: true });
        await vi.advanceTimersByTimeAsync(3000);
        expect(engine.turnWebcamOn).toHaveBeenCalledOnce();
        await stopAndSettle();
        const meta = finalizeMeta();
        const gap = meta.webcam!.gaps![0]!;
        expect(gap.endMs - gap.startMs).toBeCloseTo(1000, -1);
        expect(gap.endMs).toBeLessThan(meta.durationMs);
        expect(getToasts().map((t) => t.message)).toEqual([messages.record.webcamUnavailable]);
      });

      it("a camera turned off again while it reopened keeps its gap open", async () => {
        let answer!: (result: "ok") => void;
        const engine = relayEngine(() => new Promise((resolve) => (answer = resolve)));
        await startWith(engine, { webcam });
        await vi.advanceTimersByTimeAsync(1000);
        broadcast({ isCameraEnabled: false });
        broadcast({ isCameraEnabled: true });
        await vi.advanceTimersByTimeAsync(0);
        broadcast({ isCameraEnabled: false });
        answer("ok");
        await vi.advanceTimersByTimeAsync(2000);
        await stopAndSettle();
        const meta = finalizeMeta();
        expect(meta.webcam!.gaps).toHaveLength(1);
        expect(meta.webcam!.gaps![0]!.endMs).toBe(meta.durationMs);
      });

      /** Off, on, off, on: the first on still opening when the second arrives. */
      async function onOffOnWhileOpening(): Promise<{
        engine: ReturnType<typeof relayEngine>;
        answers: Array<(result: "ok" | "unavailable") => void>;
      }> {
        const answers: Array<(result: "ok" | "unavailable") => void> = [];
        const engine = relayEngine(() => new Promise((resolve) => answers.push(resolve)));
        await startWith(engine, { webcam });
        await vi.advanceTimersByTimeAsync(1000);
        broadcast({ isCameraEnabled: false });
        broadcast({ isCameraEnabled: true });
        await vi.advanceTimersByTimeAsync(0);
        broadcast({ isCameraEnabled: false });
        broadcast({ isCameraEnabled: true });
        await vi.advanceTimersByTimeAsync(500);
        // The first on, dropped by the engine (turned off again), answers "ok".
        answers[0]!("ok");
        await vi.advanceTimersByTimeAsync(0);
        return { engine, answers };
      }

      it("only the newest on closes the gap, once its camera's frames are back", async () => {
        const { engine, answers } = await onOffOnWhileOpening();
        expect(engine.turnWebcamOn).toHaveBeenCalledTimes(2);
        // The second camera is still opening: the file still holds its last frame.
        await vi.advanceTimersByTimeAsync(2000);
        answers[1]!("ok");
        await vi.advanceTimersByTimeAsync(1000);
        await stopAndSettle();
        const meta = finalizeMeta();
        expect(meta.webcam!.gaps).toHaveLength(1);
        const gap = meta.webcam!.gaps![0]!;
        expect(gap.endMs - gap.startMs).toBeCloseTo(2500, -1);
        expect(gap.endMs).toBeLessThan(meta.durationMs);
      });

      it("a newest on that fails ends the gap where the file ends, not at the first on", async () => {
        const { answers } = await onOffOnWhileOpening();
        await vi.advanceTimersByTimeAsync(2000);
        answers[1]!("unavailable");
        await vi.advanceTimersByTimeAsync(1000);
        await stopAndSettle();
        const meta = finalizeMeta();
        const gap = meta.webcam!.gaps![0]!;
        expect(gap.endMs - gap.startMs).toBeCloseTo(2500, -1);
        expect(getToasts().map((t) => t.message)).toEqual([messages.record.webcamUnavailable]);
      });
    });

    it("tells main when the engine reports the webcam ended, so the bubble rejoins the capture", async () => {
      const ended = vi.fn(async () => {});
      window.electronAPI.recordingWebcamEnded = ended;
      await startWith(fakeEngine({ webcam: webcamHandle() }), { webcam });
      const id = createCalls()[0]![0];
      expect(ended).not.toHaveBeenCalled();
      prepareEngineMock.mock.calls.at(-1)![0].onWebcamEnded!();
      expect(ended).toHaveBeenCalledExactlyOnceWith(id);
      await stopAndSettle();
    });

    it("a webcam that ends under native tells the user the camera stopped, once the take is saved", async () => {
      const engine = fakeEngine({ webcam: webcamHandle(), transport: "native" });
      await startWith(engine, { webcam });
      prepareEngineMock.mock.calls.at(-1)![0].onWebcamEnded!();
      await stopAndSettle();
      expect(getToasts().map((t) => t.message)).toEqual([messages.record.webcamStoppedNative]);
      for (const toast of getToasts()) dismissToast(toast.id);
    });

    it("a webcam encoder that fails mid-take under native says the webcam was not saved", async () => {
      const engine = fakeEngine({
        webcam: webcamHandle({ isUsable: () => false }),
        transport: "native",
      });
      await startWith(engine, { webcam });
      prepareEngineMock.mock.calls.at(-1)![0].onWebcamEnded!();
      await stopAndSettle();
      expect(getToasts().map((t) => t.message)).toEqual([messages.record.webcamNotSaved]);
      for (const toast of getToasts()) dismissToast(toast.id);
    });

    it("a camera lost during the countdown, before the take begins, is reported under native", async () => {
      prepareEngineMock.mockImplementation(async (options: EngineOptions) => {
        options.onWebcamEnded!();
        return fakePrepared(fakeEngine({ transport: "native" }));
      });
      store.requestStartRecording(() => ({ ...input, webcam }));
      await vi.advanceTimersByTimeAsync(3000);
      expect(store.getRecorderSnapshot().status).toBe("recording");
      await stopAndSettle();
      expect(getToasts().map((t) => t.message)).toEqual([messages.record.webcamStoppedNative]);
      for (const toast of getToasts()) dismissToast(toast.id);
    });

    it("a camera that failed to open at the start of a native take says the camera stopped", async () => {
      prepareEngineMock.mockImplementation(async (options: EngineOptions) => {
        await options.onWebcamUnavailable!();
        return fakePrepared(fakeEngine({ webcam: null, transport: "native" }));
      });
      store.requestStartRecording(() => ({ ...input, webcam }));
      await vi.advanceTimersByTimeAsync(3000);
      await stopAndSettle();
      expect(getToasts().map((t) => t.message)).toEqual([messages.record.webcamStoppedNative]);
      for (const toast of getToasts()) dismissToast(toast.id);
    });

    it("a webcam that ends under Chromium says nothing: the face is in the screen", async () => {
      const engine = fakeEngine({ webcam: webcamHandle(), transport: "chromium" });
      await startWith(engine, { webcam });
      prepareEngineMock.mock.calls.at(-1)![0].onWebcamEnded!();
      await stopAndSettle();
      expect(getToasts()).toEqual([]);
    });

    describe("a camera that does not open at the start of the take", () => {
      afterEach(() => {
        for (const toast of getToasts()) dismissToast(toast.id);
      });

      /** The engine reports the camera unavailable while it prepares, as the real one does. */
      const startWithUnavailableCamera = async (): Promise<string[]> => {
        const order: string[] = [];
        window.electronAPI.recordingWebcamEnded = vi.fn(async () => {
          order.push("main told");
        });
        prepareEngineMock.mockImplementation(async (options: EngineOptions) => {
          await options.onWebcamUnavailable!();
          order.push("screen requested");
          return fakePrepared(fakeEngine({ webcam: null }));
        });
        store.requestStartRecording(() => ({ ...input, webcam }));
        await vi.advanceTimersByTimeAsync(3000);
        expect(store.getRecorderSnapshot().status).toBe("recording");
        return order;
      };

      it("tells main before the screen is requested, so the bubble is recorded in the screen", async () => {
        const order = await startWithUnavailableCamera();
        expect(window.electronAPI.recordingWebcamEnded).toHaveBeenCalledExactlyOnceWith(
          createCalls()[0]![0],
        );
        expect(order).toEqual(["main told", "screen requested"]);
        await stopAndSettle();
      });

      it("fails the start when main cannot acknowledge the fallback, releasing the take", async () => {
        // The engine refuses to record a screen whose capture would leave the bubble out.
        window.electronAPI.recordingWebcamEnded = vi.fn(async () => {
          throw new Error("ipc down");
        });
        prepareEngineMock.mockImplementation(async (options: EngineOptions) => {
          await options.onWebcamUnavailable!();
          return fakePrepared();
        });
        store.requestStartRecording(() => ({ ...input, webcam }));
        await vi.advanceTimersByTimeAsync(3000);
        expect(store.getRecorderSnapshot().status).toBe("idle");
        expect(reportErrorMock).toHaveBeenCalledWith(
          messages.record.errorStart,
          expect.any(Error),
          expect.anything(),
        );
        expect(window.electronAPI.recordingAbort).toHaveBeenCalledWith(createCalls()[0]![0]);
        expect(window.electronAPI.recordingStop).toHaveBeenCalled();
      });

      it("tells the user when main could not create the webcam session", async () => {
        recordingCreateMock.mockImplementation(async (...args: unknown[]) => {
          if (args[1] === "webcam") throw new Error("Error invoking remote method: EACCES");
          return { tempPath: "/tmp/s" };
        });
        try {
          await startWith(fakeEngine(), { webcam });
          await stopAndSettle();
          expect(getToasts().map((t) => t.message)).toEqual([messages.record.webcamUnavailable]);
        } finally {
          recordingCreateMock.mockImplementation(async () => {
            callOrder.push("recordingCreate");
            return { tempPath: "/tmp/s" };
          });
        }
      });

      it("opens no webcam session or camera where this OS cannot record it apart, and says nothing (legacy path)", async () => {
        const supported = window.electronAPI.recordingWebcamTrackSupported;
        window.electronAPI.recordingWebcamTrackSupported = vi.fn(async () => false);
        try {
          await startWith(fakeEngine(), { webcam });
          expect(createCalls().map((call) => call[1])).toEqual(["recording"]);
          expect(prepareEngineMock.mock.calls.at(-1)![0].webcam).toBeNull();
          await stopAndSettle();
          expect(getToasts()).toEqual([]);
        } finally {
          window.electronAPI.recordingWebcamTrackSupported = supported;
        }
      });

      it("takes the legacy path, silently, when the capability cannot be read", async () => {
        const supported = window.electronAPI.recordingWebcamTrackSupported;
        window.electronAPI.recordingWebcamTrackSupported = vi.fn(async () => {
          throw new Error("no handler");
        });
        try {
          await startWith(fakeEngine(), { webcam });
          expect(createCalls().map((call) => call[1])).toEqual(["recording"]);
          expect(prepareEngineMock.mock.calls.at(-1)![0].webcam).toBeNull();
          await stopAndSettle();
          expect(getToasts()).toEqual([]);
        } finally {
          window.electronAPI.recordingWebcamTrackSupported = supported;
        }
      });

      it("tells the user once the take is saved, and not on the next take", async () => {
        await startWithUnavailableCamera();
        expect(getToasts()).toEqual([]); // the app is hidden during the take
        await stopAndSettle();
        expect(getToasts().map((t) => t.message)).toEqual([messages.record.webcamUnavailable]);
        dismissToast(getToasts()[0]!.id);
        await startWith(fakeEngine({ webcam: webcamHandle() }), { webcam });
        await stopAndSettle();
        expect(getToasts()).toEqual([]);
      });
    });

    it("a camera turned off during the countdown acquires the take again, without it", async () => {
      prepareEngineMock.mockImplementation(async () => fakePrepared());
      let resolves = 0;
      store.requestStartRecording(() => ({ ...input, webcam: resolves++ === 0 ? webcam : null }));
      await vi.advanceTimersByTimeAsync(3000);
      expect(store.getRecorderSnapshot().status).toBe("recording");
      expect(prepareEngineMock).toHaveBeenCalledTimes(2);
      expect(prepareEngineMock.mock.calls.at(-1)![0].webcam).toBeNull();
      await stopAndSettle();
    });

    it("a camera turned on during the countdown acquires the take again, with it", async () => {
      prepareEngineMock.mockImplementation(async () => fakePrepared());
      let resolves = 0;
      store.requestStartRecording(() => ({ ...input, webcam: resolves++ === 0 ? null : webcam }));
      await vi.advanceTimersByTimeAsync(3000);
      expect(store.getRecorderSnapshot().status).toBe("recording");
      expect(prepareEngineMock).toHaveBeenCalledTimes(2);
      expect(prepareEngineMock.mock.calls.at(-1)![0].webcam).toMatchObject({
        deviceId: "cam-1",
        lines: 720,
      });
      await stopAndSettle();
    });

    it("a camera turned off and on again during the countdown acquires the take again", async () => {
      const first = fakePrepared(fakeEngine({ webcam: webcamHandle() }));
      const second = fakePrepared(fakeEngine({ webcam: webcamHandle() }));
      prepareEngineMock.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
      store.requestStartRecording(() => ({ ...input, webcam }));
      await vi.advanceTimersByTimeAsync(0);
      // Off ends the prepared engine's webcam for good; on again cannot reopen it.
      broadcast({ isCameraEnabled: false });
      expect(first.endWebcam).toHaveBeenCalledOnce();
      broadcast({ isCameraEnabled: true });
      await vi.advanceTimersByTimeAsync(3000);
      expect(store.getRecorderSnapshot().status).toBe("recording");
      // The input is the same as when the countdown began, yet the take is not the dead one.
      expect(prepareEngineMock).toHaveBeenCalledTimes(2);
      expect(first.begin).not.toHaveBeenCalled();
      expect(first.release).toHaveBeenCalled();
      expect(second.begin).toHaveBeenCalledOnce();
      await stopAndSettle();
    });

    it("a cancel during the countdown aborts the take once both sessions exist", async () => {
      let created!: () => void;
      recordingCreateMock.mockImplementation(async (...args: unknown[]) => {
        if (args[1] === "webcam") await new Promise<void>((r) => (created = r));
        return { tempPath: "/tmp/s" };
      });
      try {
        prepareEngineMock.mockImplementation(async () => fakePrepared());
        store.requestStartRecording(() => ({ ...input, webcam }));
        await vi.advanceTimersByTimeAsync(0);
        store.stopOrCancelRecording();
        await vi.advanceTimersByTimeAsync(0);
        // Main would create the webcam file after the abort and nobody would delete it.
        expect(window.electronAPI.recordingAbort).not.toHaveBeenCalled();
        created();
        await vi.advanceTimersByTimeAsync(0);
        expect(window.electronAPI.recordingAbort).toHaveBeenCalledOnce();
      } finally {
        recordingCreateMock.mockImplementation(async () => {
          callOrder.push("recordingCreate");
          return { tempPath: "/tmp/s" };
        });
      }
    });
  });
});
