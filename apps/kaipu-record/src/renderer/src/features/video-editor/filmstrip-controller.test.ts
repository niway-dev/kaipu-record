import { describe, expect, it } from "vitest";
import {
  FilmstripController,
  REST_MS,
  type FilmstripTarget,
  type FilmstripWorkerPort,
} from "./filmstrip-controller";
import { FilmstripStore, type FilmstripTimers } from "./filmstrip-store";
import type {
  FilmstripRequestMessage,
  FilmstripWorkerInput,
  FilmstripWorkerOutput,
} from "./filmstrip-messages";
import { THUMB_TILE_PX } from "./components/timeline-geometry";
import type { TimelineView } from "./components/timeline-view";

function fakeTimers() {
  let now = 1000;
  let nextId = 1;
  const pending = new Map<number, { at: number; fn: () => void }>();
  const timers: FilmstripTimers = {
    now: () => now,
    set: (fn, ms) => {
      const id = nextId++;
      pending.set(id, { at: now + ms, fn });
      return id;
    },
    clear: (handle) => {
      pending.delete(handle as number);
    },
  };
  return {
    timers,
    advance(ms: number) {
      const target = now + ms;
      for (;;) {
        const due = [...pending]
          .filter(([, t]) => t.at <= target)
          .sort((a, b) => a[1].at - b[1].at);
        if (due.length === 0) break;
        const [id, t] = due[0];
        pending.delete(id);
        now = Math.max(now, t.at);
        t.fn();
      }
      now = target;
    },
  };
}

class FakeWorker implements FilmstripWorkerPort {
  sent: FilmstripWorkerInput[] = [];
  terminated = false;
  onmessage: ((event: { data: FilmstripWorkerOutput }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  postMessage(message: FilmstripWorkerInput): void {
    this.sent.push(message);
  }
  terminate(): void {
    this.terminated = true;
  }
  emit(message: FilmstripWorkerOutput): void {
    this.onmessage?.({ data: message });
  }
  get requests(): FilmstripRequestMessage[] {
    return this.sent.filter((m): m is FilmstripRequestMessage => m.type === "request");
  }
}

const URL_A = "kaipu-media://recording/a";
const URL_B = "kaipu-media://webcam/a";

/** 30-minute take, a 1000 px lane, zoomed to 2,000%. */
function zoomedView(scroll = 0): TimelineView {
  return { zoom: 20, scroll, laneWidth: 1000, duration: 1800 };
}

function target(overrides: Partial<FilmstripTarget> = {}): FilmstripTarget {
  return {
    fileKey: URL_A,
    duration: 1800,
    fileOffset: 0,
    clips: [{ timelineStart: 0, timelineEnd: 1800, sourceStart: 0, sourceEnd: 1800 }],
    legacy: [],
    ...overrides,
  };
}

function setup(
  options: {
    view?: () => TimelineView;
    terminateOnIdleClose?: boolean;
    prewarm?: boolean;
    jobTimeoutMs?: number;
  } = {},
) {
  const clock = fakeTimers();
  const workers: FakeWorker[] = [];
  const store = new FilmstripStore({
    createUrl: () => "blob:x",
    revokeUrl: () => {},
    timers: clock.timers,
  });
  let view = zoomedView();
  const controller = new FilmstripController({
    store,
    createWorker: () => {
      const w = new FakeWorker();
      workers.push(w);
      return w;
    },
    getView: options.view ?? (() => view),
    timers: clock.timers,
    terminateOnIdleClose: options.terminateOnIdleClose,
    prewarm: options.prewarm,
    jobTimeoutMs: options.jobTimeoutMs,
  });
  return {
    controller,
    store,
    clock,
    workers,
    setView(next: TimelineView) {
      view = next;
      controller.viewChanged();
    },
    done(worker: FakeWorker, requestId: number, fileKey: string) {
      worker.emit({
        type: "done",
        requestId,
        fileKey,
        outcome: "complete",
        frames: 0,
        skippedNoFrame: 0,
        skippedOverCap: 0,
        failed: 0,
        openedFile: false,
        openMs: 0,
        elapsedMs: 1,
      });
    },
  };
}

describe("FilmstripController", () => {
  it("prewarms at editor open without requesting frames, and never prewarms while paused", () => {
    const { controller, workers } = setup({ prewarm: true });
    controller.setPaused(true);
    controller.setTargets([target()]);
    expect(workers).toHaveLength(0);
    controller.setPaused(false);
    controller.setTargets([target()]);
    expect(workers[0].sent).toEqual([{ type: "prepare", url: URL_A }]);
    controller.setTargets([target()]);
    expect(workers[0].sent).toHaveLength(1);
  });

  it("asks for nothing until the view has rested for 120 ms, then asks once", () => {
    const { controller, clock, workers } = setup();
    controller.setTargets([target()]);
    clock.advance(REST_MS - 1);
    expect(workers).toHaveLength(0);
    clock.advance(1);
    expect(workers).toHaveLength(1);
    expect(workers[0].requests).toHaveLength(1);
    expect(workers[0].requests[0].fileKey).toBe(URL_A);
    expect(workers[0].requests[0].url).toBe(URL_A);
  });

  it("AC1/AC2 input: at 2,000% on a 30-minute take it asks for one slot inside each tile on screen, then for the margin", () => {
    const { controller, clock, workers, done } = setup();
    controller.setTargets([target()]);
    clock.advance(REST_MS);
    const [onScreen] = workers[0].requests;
    // 90 s are shown (1000 px at 20x of 1800 s) in tiles of THUMB_TILE_PX px: one slot per tile.
    const count = Math.round((1800 * ((1000 * 20) / 1800)) / THUMB_TILE_PX);
    const tile = 1800 / count;
    expect(onScreen.slots.every((s) => s.visible)).toBe(true);
    expect(onScreen.slots.length).toBeGreaterThanOrEqual(Math.floor(1000 / THUMB_TILE_PX));
    expect(onScreen.slots.length).toBeLessThanOrEqual(Math.ceil(1000 / THUMB_TILE_PX) + 1);
    for (const slot of onScreen.slots) {
      // The slot covers its tile: any frame that fills it is inside the tile.
      const i = Math.floor((slot.start + slot.end) / 2 / tile);
      expect(slot.start).toBeCloseTo(i * tile, 6);
      expect(slot.end).toBeCloseTo((i + 1) * tile, 6);
      expect(slot.end - slot.start).toBeCloseTo(tile, 6);
    }
    // The margin is its own request, sent once the tiles on screen are answered.
    expect(workers[0].requests).toHaveLength(1);
    done(workers[0], onScreen.requestId, URL_A);
    expect(workers[0].requests).toHaveLength(2);
    const margin = workers[0].requests[1];
    expect(margin.slots.length).toBeGreaterThan(0);
    expect(margin.slots.every((s) => !s.visible)).toBe(true);
    expect(margin.slots.length + onScreen.slots.length).toBeLessThanOrEqual(192);
    for (const slot of [...onScreen.slots, ...margin.slots]) {
      expect(slot.start).toBeGreaterThanOrEqual(0);
      expect(slot.end).toBeLessThanOrEqual(1800);
    }
  });

  it("asks for the tiles on screen of every file before any file's margin", () => {
    const { controller, clock, workers, done } = setup();
    controller.setTargets([target(), target({ fileKey: URL_B })]);
    clock.advance(REST_MS);
    const worker = workers[0];
    const order: Array<[string, boolean]> = [];
    const note = () => {
      const r = worker.requests.at(-1)!;
      order.push([r.fileKey, r.slots.every((s) => s.visible)]);
    };
    note();
    for (let i = 0; i < 3; i++) {
      const r = worker.requests.at(-1)!;
      done(worker, r.requestId, r.fileKey);
      note();
    }
    expect(order).toEqual([
      [URL_A, true],
      [URL_B, true],
      // Z6: the margins start with the file the worker has open, so it is not closed and
      // reopened for each file in turn.
      [URL_B, false],
      [URL_A, false],
    ]);
  });

  it("AC3: at fit zoom it asks for nothing", () => {
    const { controller, clock, workers } = setup({
      view: () => ({ zoom: 1, scroll: 0, laneWidth: 1000, duration: 1800 }),
    });
    controller.setTargets([target()]);
    clock.advance(1000);
    expect(workers).toHaveLength(0);
  });

  it("AC7: scrolling without stopping starts no decode, and the job in flight is cancelled", () => {
    const { controller, clock, workers, setView } = setup();
    controller.setTargets([target()]);
    clock.advance(REST_MS);
    const worker = workers[0];
    const first = worker.requests[0];
    expect(first).toBeDefined();

    // Scroll for two seconds, a tick every 50 ms: never 120 ms of rest.
    for (let i = 1; i <= 40; i++) {
      setView(zoomedView(i * 30));
      clock.advance(50);
    }
    expect(worker.requests).toHaveLength(1);
    expect(worker.sent.filter((m) => m.type === "cancel")).toEqual([
      { type: "cancel", requestId: first.requestId },
    ]);

    // The view rests: one new request, nearest the new place, moving right.
    worker.emit({
      type: "done",
      requestId: first.requestId,
      fileKey: URL_A,
      outcome: "cancelled",
      frames: 0,
      skippedNoFrame: 0,
      skippedOverCap: 0,
      failed: 0,
      openedFile: false,
      openMs: 0,
      elapsedMs: 1,
    });
    clock.advance(REST_MS);
    expect(worker.requests).toHaveLength(2);
    expect(worker.requests[1].direction).toBe(1);
  });

  it("AC6: nothing is requested while paused, the job is stopped, and it resumes after a rest", () => {
    const { controller, clock, workers } = setup();
    controller.setTargets([target()]);
    clock.advance(REST_MS);
    const worker = workers[0];
    controller.setPaused(true);
    expect(worker.sent.at(-1)).toEqual({ type: "close" });

    controller.viewChanged();
    controller.setTargets([target()]);
    clock.advance(5000);
    expect(worker.requests).toHaveLength(1);

    controller.setPaused(false);
    clock.advance(REST_MS - 1);
    expect(worker.requests).toHaveLength(1);
    clock.advance(1);
    expect(worker.requests).toHaveLength(2);
  });

  it("asks for the files of several lanes one after another, never two at once", () => {
    const { controller, clock, workers, done } = setup();
    controller.setTargets([target(), target({ fileKey: URL_B })]);
    clock.advance(REST_MS);
    const worker = workers[0];
    expect(worker.requests.map((r) => r.fileKey)).toEqual([URL_A]);
    done(worker, worker.requests[0].requestId, URL_A);
    expect(worker.requests.map((r) => r.fileKey)).toEqual([URL_A, URL_B]);
  });

  it("does not ask for a tile that already holds a frame inside its own span", () => {
    const { controller, clock, workers, store } = setup();
    const tile = 1800 / Math.round((1800 * ((1000 * 20) / 1800)) / THUMB_TILE_PX);
    // Tile 0 holds a legacy frame, tile 1 a stored one (anywhere inside its span, not its centre).
    store.add(URL_A, { timestamp: tile * 1.9, blob: new Blob(), bytes: 3 });
    controller.setTargets([target({ legacy: [{ timestamp: 0.1 }] })]);
    clock.advance(REST_MS);
    const starts = workers[0].requests[0].slots.map((s) => s.start);
    expect(starts.every((start) => start >= tile * 2)).toBe(true);
    expect(starts.length).toBeGreaterThan(0);
  });

  it("plans the file's own time: a file offset moves the slots, and a clip bounds them", () => {
    const { controller, clock, workers } = setup();
    controller.setTargets([
      target({
        fileOffset: 10, // the file starts 10 s after the source axis
        clips: [{ timelineStart: 0, timelineEnd: 1800, sourceStart: 100, sourceEnd: 1800 }],
        duration: 1790,
      }),
    ]);
    clock.advance(REST_MS);
    const slots = workers[0].requests[0].slots;
    // Nothing before the clip's start in the file's time (100 − 10 = 90), and nothing below 0.
    expect(Math.min(...slots.map((s) => s.start))).toBeGreaterThanOrEqual(88);
  });

  it("skips a file with an unknown duration", () => {
    const { controller, clock, workers } = setup();
    controller.setTargets([target({ duration: Infinity })]);
    clock.advance(1000);
    expect(workers).toHaveLength(0);
  });

  it("stores the frames a request posts, and drops those of a request from before a reset", () => {
    const { controller, clock, workers, store } = setup();
    controller.setTargets([target()]);
    clock.advance(REST_MS);
    const worker = workers[0];
    const id = worker.requests[0].requestId;
    const frame = (timestamp: number): FilmstripWorkerOutput => ({
      type: "frame",
      requestId: id,
      fileKey: URL_A,
      slotIndex: 0,
      timestamp,
      blob: new Blob(),
      bytes: 3000,
      decodeMs: 1,
      encodeMs: 1,
    });
    worker.emit(frame(2));
    expect(store.liveFrames(URL_A).map((f) => f.timestamp)).toEqual([2]);

    // AC10: a workspace switch empties the store and closes the file; a late frame is dropped.
    controller.reset();
    expect(store.liveFrames(URL_A)).toHaveLength(0);
    expect(worker.sent.at(-1)).toEqual({ type: "close" });
    worker.emit(frame(3));
    expect(store.liveFrames(URL_A)).toHaveLength(0);
  });

  it("AC1: publishes the final requested frame before decoder teardown reports done", () => {
    const { controller, clock, workers, store, done } = setup();
    controller.setTargets([target()]);
    clock.advance(REST_MS);
    const worker = workers[0];
    const id = worker.requests[0].requestId;
    const timestamps = worker.requests[0].slots.map((slot) => (slot.start + slot.end) / 2);
    for (const timestamp of timestamps) {
      worker.emit({
        type: "frame",
        requestId: id,
        fileKey: URL_A,
        slotIndex: 0,
        timestamp,
        blob: new Blob(),
        bytes: 3000,
        decodeMs: 1,
        encodeMs: 1,
      });
    }
    expect(store.frames(URL_A)).toHaveLength(timestamps.length); // no done message yet
    done(worker, id, URL_A);
    expect(store.frames(URL_A)).toHaveLength(timestamps.length);
  });

  it("terminates the worker when its file closes for being idle, if told to, and starts a new one next time", () => {
    const { controller, clock, workers, done } = setup({ terminateOnIdleClose: true });
    controller.setTargets([target()]);
    clock.advance(REST_MS);
    const first = workers[0];
    done(first, first.requests[0].requestId, URL_A); // the tiles on screen
    done(first, first.requests[1].requestId, URL_A); // the margin: nothing is running now
    first.emit({ type: "file", event: "closed", url: URL_A, reason: "idle" });
    expect(first.terminated).toBe(true);

    controller.viewChanged();
    clock.advance(REST_MS);
    expect(workers).toHaveLength(2);
    expect(workers[1].requests).toHaveLength(1);
  });

  it("does not end the worker for an idle close that arrives while a request is running", () => {
    const { controller, clock, workers } = setup({ terminateOnIdleClose: true });
    controller.setTargets([target()]);
    clock.advance(REST_MS);
    expect(workers[0].requests).toHaveLength(1); // in flight
    workers[0].emit({ type: "file", event: "closed", url: URL_A, reason: "idle" });
    expect(workers[0].terminated).toBe(false);
  });

  it("goes on with the files still queued after the worker fails", () => {
    const { controller, clock, workers } = setup();
    controller.setTargets([target(), target({ fileKey: URL_B })]);
    clock.advance(REST_MS);
    expect(workers[0].requests.map((r) => r.fileKey)).toEqual([URL_A]);
    workers[0].onerror?.(new Error("boom"));
    expect(workers[0].terminated).toBe(true);
    expect(workers).toHaveLength(2);
    expect(workers[1].requests.map((r) => r.fileKey)).toEqual([URL_B]);
  });

  it("keeps the worker after an idle close by default (hardware decoding)", () => {
    const { controller, clock, workers } = setup();
    controller.setTargets([target()]);
    clock.advance(REST_MS);
    workers[0].emit({ type: "file", event: "closed", url: URL_A, reason: "idle" });
    expect(workers[0].terminated).toBe(false);
  });

  it("dispose ends the worker and starts nothing more", () => {
    const { controller, clock, workers } = setup();
    controller.setTargets([target()]);
    clock.advance(REST_MS);
    controller.dispose();
    expect(workers[0].terminated).toBe(true);
    controller.viewChanged();
    clock.advance(1000);
    expect(workers).toHaveLength(1);
  });

  // ---- Z1: tiles the decoder has no frame for are not asked for again -------------------

  it("Z1: a slot reported with no frame is not planned again at the next rest", () => {
    const { controller, clock, workers, store, done } = setup();
    controller.setTargets([target()]);
    clock.advance(REST_MS);
    const worker = workers[0];
    const first = worker.requests[0];
    worker.emit({
      type: "done",
      requestId: first.requestId,
      fileKey: URL_A,
      outcome: "complete",
      frames: 0,
      skippedNoFrame: 1,
      skippedOverCap: 0,
      failed: 0,
      openedFile: false,
      openMs: 0,
      elapsedMs: 1,
      noFrameSpans: [{ start: first.slots[0].start, end: first.slots[0].end }],
    });
    expect(store.emptySpans(URL_A)).toEqual([
      { start: first.slots[0].start, end: first.slots[0].end },
    ]);
    // The margin request follows; finish it, then the view rests again.
    const margin = worker.requests[1];
    done(worker, margin.requestId, URL_A);
    controller.viewChanged();
    clock.advance(REST_MS);
    const again = worker.requests.at(-1)!;
    expect(again.requestId).toBeGreaterThan(margin.requestId);
    expect(again.slots.map((s) => s.start)).toEqual(first.slots.slice(1).map((s) => s.start));
  });

  // ---- Z2: a legacy strip finishing does not cancel the job in flight ---------------------

  it("Z2: targets that did not change structurally leave the job and the rest timer alone", () => {
    const { controller, clock, workers } = setup();
    controller.setTargets([target()]);
    clock.advance(REST_MS);
    const worker = workers[0];
    const sentBefore = worker.sent.length;
    // The legacy thumbnails of a lane finished: a new array and new objects, the same files.
    controller.setTargets([target({ legacy: [{ timestamp: 5 }] })]);
    clock.advance(REST_MS * 3);
    expect(worker.sent).toHaveLength(sentBefore); // no cancel, no new request
  });

  it("Z2: a NaN duration that stays NaN is not a change, one that becomes known is", () => {
    const { controller, clock, workers } = setup();
    controller.setTargets([target({ fileKey: URL_B, duration: Number.NaN })]);
    clock.advance(REST_MS);
    expect(workers).toHaveLength(0);
    controller.setTargets([target({ fileKey: URL_B, duration: Number.NaN })]);
    clock.advance(REST_MS);
    expect(workers).toHaveLength(0);
    controller.setTargets([target({ fileKey: URL_B, duration: 60 })]);
    clock.advance(REST_MS);
    expect(workers[0].requests.map((r) => r.fileKey)).toEqual([URL_B]);
  });

  it("Z2: a change in the clips cancels the job in flight and restarts the wait", () => {
    const { controller, clock, workers } = setup();
    controller.setTargets([target()]);
    clock.advance(REST_MS);
    const worker = workers[0];
    const id = worker.requests[0].requestId;
    controller.setTargets([
      target({ clips: [{ timelineStart: 0, timelineEnd: 900, sourceStart: 0, sourceEnd: 900 }] }),
    ]);
    expect(worker.sent.at(-1)).toEqual({ type: "cancel", requestId: id });
  });

  // ---- Z4: nothing arrives mid-playback or mid-export -------------------------------------

  it("Z4: a frame that arrives after pausing is dropped, before and after resuming", () => {
    const { controller, clock, workers, store } = setup();
    controller.setTargets([target()]);
    clock.advance(REST_MS);
    const worker = workers[0];
    const id = worker.requests[0].requestId;
    const frame = (timestamp: number): FilmstripWorkerOutput => ({
      type: "frame",
      requestId: id,
      fileKey: URL_A,
      slotIndex: 0,
      timestamp,
      blob: new Blob(),
      bytes: 3000,
      decodeMs: 1,
      encodeMs: 1,
    });
    controller.setPaused(true);
    worker.emit(frame(2));
    expect(store.liveFrames(URL_A)).toHaveLength(0);
    controller.setPaused(false);
    worker.emit(frame(3));
    expect(store.liveFrames(URL_A)).toHaveLength(0);
  });

  it("Z4: a done that arrives while paused records no empty spans", () => {
    const { controller, clock, workers, store } = setup();
    controller.setTargets([target()]);
    clock.advance(REST_MS);
    const worker = workers[0];
    const id = worker.requests[0].requestId;
    controller.setPaused(true);
    worker.emit({
      type: "done",
      requestId: id,
      fileKey: URL_A,
      outcome: "cancelled",
      frames: 0,
      skippedNoFrame: 1,
      skippedOverCap: 0,
      failed: 0,
      openedFile: false,
      openMs: 0,
      elapsedMs: 1,
      noFrameSpans: [{ start: 0, end: 1 }],
    });
    expect(store.emptySpans(URL_A)).toEqual([]);
  });

  // ---- Z6: one open file at a time, a hung decode, a broken URL, a file joined twice ------

  it("Z6: a recording joined twice is one request per file, with the slots of both clips", () => {
    const { controller, clock, workers, done } = setup();
    const clip = { timelineStart: 0, timelineEnd: 900, sourceStart: 0, sourceEnd: 900 };
    controller.setTargets([
      target({ clips: [clip] }),
      target({
        fileOffset: 900,
        clips: [{ timelineStart: 900, timelineEnd: 1800, sourceStart: 900, sourceEnd: 1800 }],
      }),
    ]);
    clock.advance(REST_MS);
    const worker = workers[0];
    const keys: string[] = [worker.requests.at(-1)!.fileKey];
    for (let i = 0; i < 4; i++) {
      const r = worker.requests.at(-1)!;
      done(worker, r.requestId, r.fileKey);
      if (worker.requests.at(-1) !== r) keys.push(worker.requests.at(-1)!.fileKey);
    }
    expect(keys).toEqual([URL_A, URL_A]); // on screen, then the margin: not twice each
    for (const r of worker.requests) {
      const starts = r.slots.map((s) => `${s.start}:${s.end}`);
      expect(new Set(starts).size).toBe(starts.length);
      expect(r.slots.length).toBeLessThanOrEqual(192);
    }
  });

  it("Z6: a request that sends nothing for jobTimeoutMs gets a new worker and the queue goes on", () => {
    const { controller, clock, workers } = setup({ jobTimeoutMs: 1000 });
    controller.setTargets([target(), target({ fileKey: URL_B })]);
    clock.advance(REST_MS);
    expect(workers[0].requests.map((r) => r.fileKey)).toEqual([URL_A]);
    clock.advance(999);
    expect(workers).toHaveLength(1);
    clock.advance(1);
    expect(workers[0].terminated).toBe(true);
    expect(workers).toHaveLength(2);
    // The hung file is not blacklisted: the queue simply moves to the next request.
    expect(workers[1].requests.map((r) => r.fileKey)).toEqual([URL_B]);
  });

  // One clip that ends with the screen: the hung request is the only one, there is no margin to
  // carry its slots.
  const ON_SCREEN_ONLY = [{ timelineStart: 0, timelineEnd: 90, sourceStart: 0, sourceEnd: 90 }];

  it("Z6: a hung request with nothing else queued is asked for again, without the view changing", () => {
    const { controller, clock, workers } = setup({ jobTimeoutMs: 1000 });
    controller.setTargets([target({ clips: ON_SCREEN_ONLY })]);
    clock.advance(REST_MS);
    expect(workers[0].requests).toHaveLength(1);
    clock.advance(1000);
    expect(workers).toHaveLength(2);
    expect(workers[1].requests.map((r) => r.fileKey)).toEqual([URL_A]);
  });

  it("Z6: a hung request is asked for again after the other files", () => {
    const { controller, clock, workers, done } = setup({ jobTimeoutMs: 1000 });
    controller.setTargets([
      target({ clips: ON_SCREEN_ONLY }),
      target({ fileKey: URL_B, clips: ON_SCREEN_ONLY }),
    ]);
    clock.advance(REST_MS);
    clock.advance(1000);
    const second = workers[1];
    expect(second.requests.map((r) => r.fileKey)).toEqual([URL_B]);
    done(second, second.requests[0].requestId, URL_B);
    expect(second.requests.map((r) => r.fileKey)).toEqual([URL_B, URL_A]);
  });

  it("Z6: a file that hangs twice in a row is not asked for again until a reset", () => {
    const { controller, clock, workers } = setup({ jobTimeoutMs: 1000 });
    controller.setTargets([target({ clips: ON_SCREEN_ONLY })]);
    clock.advance(REST_MS);
    clock.advance(1000); // first hang: asked again on a new worker
    clock.advance(1000); // second hang: given up
    clock.advance(10_000);
    expect(workers.flatMap((w) => w.requests)).toHaveLength(2);
    controller.reset();
    controller.viewChanged();
    clock.advance(REST_MS);
    expect(workers.flatMap((w) => w.requests)).toHaveLength(3);
  });

  it("Z6: every frame of a request restarts its timeout", () => {
    const { controller, clock, workers } = setup({ jobTimeoutMs: 1000 });
    controller.setTargets([target()]);
    clock.advance(REST_MS);
    const worker = workers[0];
    const id = worker.requests[0].requestId;
    for (let i = 0; i < 5; i++) {
      clock.advance(800);
      worker.emit({
        type: "frame",
        requestId: id,
        fileKey: URL_A,
        slotIndex: 0,
        timestamp: i,
        blob: new Blob(),
        bytes: 3000,
        decodeMs: 1,
        encodeMs: 1,
      });
    }
    expect(workers).toHaveLength(1);
    expect(worker.terminated).toBe(false);
  });

  it("Z6: a finished request, a pause and a reset all stop the timeout", () => {
    const { controller, clock, workers, done } = setup({ jobTimeoutMs: 1000 });
    controller.setTargets([target()]);
    clock.advance(REST_MS);
    const worker = workers[0];
    done(worker, worker.requests[0].requestId, URL_A); // the margin request is now in flight
    controller.setPaused(true);
    clock.advance(5000);
    expect(workers).toHaveLength(1);
    expect(worker.terminated).toBe(false);
    controller.setPaused(false);
    clock.advance(REST_MS);
    controller.reset();
    clock.advance(5000);
    expect(workers).toHaveLength(1);
  });

  it("Z6: a file whose request errors is not asked for again until a reset", () => {
    const { controller, clock, workers, done } = setup();
    controller.setTargets([target(), target({ fileKey: URL_B })]);
    clock.advance(REST_MS);
    const worker = workers[0];
    const first = worker.requests[0];
    expect(first.fileKey).toBe(URL_A);
    worker.emit({ type: "error", requestId: first.requestId, message: "404" });
    const second = worker.requests[1];
    expect(second.fileKey).toBe(URL_B);
    done(worker, second.requestId, URL_B);
    // The margins: the broken file's one is skipped, the other file's one goes.
    expect(worker.requests.map((r) => r.fileKey)).toEqual([URL_A, URL_B, URL_B]);
    done(worker, worker.requests[2].requestId, URL_B);
    controller.viewChanged();
    clock.advance(REST_MS);
    expect(worker.requests.slice(3).every((r) => r.fileKey === URL_B)).toBe(true);
    controller.reset();
    controller.viewChanged();
    clock.advance(REST_MS);
    expect(worker.requests.at(-1)!.fileKey).toBe(URL_A);
  });

  it("Z6: an error that is not about the request in flight (a prepare) blacklists nothing", () => {
    const { controller, workers, clock } = setup({ prewarm: true });
    controller.setTargets([target()]);
    workers[0].emit({ type: "error", requestId: 0, message: "could not prepare" });
    clock.advance(REST_MS);
    expect(workers[0].requests.map((r) => r.fileKey)).toEqual([URL_A]);
  });
});
