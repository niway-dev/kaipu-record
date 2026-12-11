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

  it("is bounded: the timeout is a few seconds, not a hang", () => {
    expect(CLOSE_FLUSH_TIMEOUT_MS).toBeGreaterThanOrEqual(1000);
    expect(CLOSE_FLUSH_TIMEOUT_MS).toBeLessThanOrEqual(10_000);
  });
});
