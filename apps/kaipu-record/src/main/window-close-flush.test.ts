import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CloseFlush, CLOSE_FLUSH_TIMEOUT_MS } from "./window-close-flush";

class FakeWindow extends EventEmitter {
  destroyed = false;
  readonly sent: Array<{ channel: string; payload: { requestId: number } }> = [];
  readonly webContents = Object.assign(new EventEmitter(), {
    isCrashed: () => false,
    send: (channel: string, payload: { requestId: number }) => this.sent.push({ channel, payload }),
  });
  isDestroyed(): boolean {
    return this.destroyed;
  }
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("CloseFlush", () => {
  it("asks the window to flush and holds the close until the renderer answers", async () => {
    const closeFlush = new CloseFlush("close-flush", 3000);
    const window = new FakeWindow();
    let released = false;
    const flushed = closeFlush.flush(window as never).then(() => (released = true));

    expect(window.sent.map((s) => s.channel)).toEqual(["close-flush"]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(released).toBe(false);

    closeFlush.answer(window.sent[0]!.payload.requestId);
    await flushed;
    expect(released).toBe(true);
  });

  it("releases the close after the timeout when the renderer is stuck, so quitting never hangs", async () => {
    const closeFlush = new CloseFlush("close-flush", CLOSE_FLUSH_TIMEOUT_MS);
    const window = new FakeWindow();
    const flushed = closeFlush.flush(window as never);
    await vi.advanceTimersByTimeAsync(CLOSE_FLUSH_TIMEOUT_MS);
    await expect(flushed).resolves.toBeUndefined();
  });

  it("releases the close at once for a window with no renderer left to flush", async () => {
    const closeFlush = new CloseFlush("close-flush", 3000);
    const window = new FakeWindow();
    window.destroyed = true;
    await expect(closeFlush.flush(window as never)).resolves.toBeUndefined();
    expect(window.sent).toEqual([]);
  });

  describe("begin", () => {
    it("starts one flush however many closes and quits arrive while it is in flight", async () => {
      const closeFlush = new CloseFlush("close-flush", 3000);
      const window = new FakeWindow();
      const outcomes: string[] = [];
      closeFlush.begin(window as never, { quit: false }, (o) => outcomes.push(o));
      closeFlush.begin(window as never, { quit: false }, (o) => outcomes.push(o));
      closeFlush.begin(window as never, { quit: true }, (o) => outcomes.push(o));

      expect(window.sent).toHaveLength(1);
      closeFlush.answer(window.sent[0]!.payload.requestId);
      await vi.advanceTimersByTimeAsync(0);
      // One continuation, and it is the quit: the quit closes the window itself.
      expect(outcomes).toEqual(["quit"]);
    });

    it("continues with a plain close when no quit was asked", async () => {
      const closeFlush = new CloseFlush("close-flush", 3000);
      const window = new FakeWindow();
      const outcomes: string[] = [];
      closeFlush.begin(window as never, { quit: false }, (o) => outcomes.push(o));
      closeFlush.answer(window.sent[0]!.payload.requestId);
      await vi.advanceTimersByTimeAsync(0);
      expect(outcomes).toEqual(["close"]);
    });

    it("forgets a quit once it was served, and flushes again for a later close", async () => {
      const closeFlush = new CloseFlush("close-flush", 3000);
      const window = new FakeWindow();
      const outcomes: string[] = [];
      closeFlush.begin(window as never, { quit: true }, (o) => outcomes.push(o));
      closeFlush.answer(window.sent[0]!.payload.requestId);
      await vi.advanceTimersByTimeAsync(0);

      closeFlush.begin(window as never, { quit: false }, (o) => outcomes.push(o));
      expect(window.sent).toHaveLength(2);
      closeFlush.answer(window.sent[1]!.payload.requestId);
      await vi.advanceTimersByTimeAsync(0);
      expect(outcomes).toEqual(["quit", "close"]);
    });
    it("drops the continuation of a quit that was cancelled while the flush was in flight", async () => {
      const closeFlush = new CloseFlush("close-flush", 3000);
      const window = new FakeWindow();
      const outcomes: string[] = [];
      closeFlush.begin(window as never, { quit: true }, (o) => outcomes.push(o));
      closeFlush.cancel();
      closeFlush.answer(window.sent[0]!.payload.requestId);
      await vi.advanceTimersByTimeAsync(0);
      expect(outcomes).toEqual([]);

      // A later close starts afresh: the cancelled quit leaves nothing behind.
      closeFlush.begin(window as never, { quit: false }, (o) => outcomes.push(o));
      closeFlush.answer(window.sent[1]!.payload.requestId);
      await vi.advanceTimersByTimeAsync(0);
      expect(outcomes).toEqual(["close"]);
    });

    it("keeps a request made after the cancel while the old flush is still in flight", async () => {
      const closeFlush = new CloseFlush("close-flush", 3000);
      const window = new FakeWindow();
      const outcomes: string[] = [];
      closeFlush.begin(window as never, { quit: true }, (o) => outcomes.push(o));
      closeFlush.cancel();
      closeFlush.begin(window as never, { quit: false }, (o) => outcomes.push(o));
      expect(window.sent).toHaveLength(1);
      closeFlush.answer(window.sent[0]!.payload.requestId);
      await vi.advanceTimersByTimeAsync(0);
      expect(outcomes).toEqual(["close"]);
    });
  });

  describe("settle", () => {
    it("joins a flush already in flight instead of sending a second request", async () => {
      const closeFlush = new CloseFlush("close-flush", 3000);
      const window = new FakeWindow();
      closeFlush.begin(window as never, { quit: false }, () => {});
      let settled = false;
      const joined = closeFlush.settle(window as never).then(() => (settled = true));
      const again = closeFlush.settle(window as never);

      expect(window.sent).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(false);
      closeFlush.answer(window.sent[0]!.payload.requestId);
      await Promise.all([joined, again]);
      expect(settled).toBe(true);
    });

    it("starts a new flush once the last one settled", async () => {
      const closeFlush = new CloseFlush("close-flush", 3000);
      const window = new FakeWindow();
      const first = closeFlush.settle(window as never);
      closeFlush.answer(window.sent[0]!.payload.requestId);
      await first;
      const second = closeFlush.settle(window as never);
      expect(window.sent).toHaveLength(2);
      closeFlush.answer(window.sent[1]!.payload.requestId);
      await second;
    });
  });

  it("is bounded: the timeout is a few seconds, not a hang", () => {
    expect(CLOSE_FLUSH_TIMEOUT_MS).toBeGreaterThanOrEqual(1000);
    expect(CLOSE_FLUSH_TIMEOUT_MS).toBeLessThanOrEqual(10_000);
  });
});
