import { PrepareRequests, type PrepareWindow } from "./workspaces/prepare-windows";

/**
 * How long a close waits for the renderer's pending saves. Long enough for a crop commit and
 * one PNG plus document write; short enough that a hung renderer never keeps the app open.
 */
export const CLOSE_FLUSH_TIMEOUT_MS = 4000;

/**
 * The close handshake: before the main window closes (or the app quits), main asks the
 * renderer to write what it still holds (a crop being edited, an edit inside the autosave
 * debounce) and holds the close until it answers. `beforeunload` cannot do this: Chromium
 * does not wait for a promise there, so the page is gone before the save lands.
 *
 * Never rejects and never waits longer than the timeout: a stuck or crashed renderer must not
 * be able to block quitting. A window with no renderer left has nothing to flush.
 */
export class CloseFlush {
  private readonly requests: PrepareRequests;
  private shared: Promise<void> | null = null;
  private beginning = false;
  private quitWanted = false;
  private generation = 0;

  constructor(
    channel: string,
    private readonly timeoutMs: number = CLOSE_FLUSH_TIMEOUT_MS,
  ) {
    this.requests = new PrepareRequests(channel, timeoutMs);
  }

  /** The renderer's answer to its request; an unknown or late id is ignored. */
  answer(requestId: number): void {
    this.requests.answer(requestId, true);
  }

  async flush(window: PrepareWindow): Promise<void> {
    const answered = await this.requests.prepare([window]);
    if (!answered) {
      console.warn(`close: the renderer did not finish saving within ${this.timeoutMs} ms`);
    }
  }

  /**
   * Resolves once the renderer saved (or the timeout passed), sending at most one request at a
   * time: a caller that arrives while one is in flight (a second Restart click, an update
   * install during a close) waits for that one. Never rejects.
   */
  settle(window: PrepareWindow): Promise<void> {
    this.shared ??= this.flush(window).finally(() => {
      this.shared = null;
    });
    return this.shared;
  }

  /**
   * Starts the flush behind a close or a quit, one at a time. A second close, or a quit, that
   * arrives while it is in flight does not send a second request (two saves racing each other):
   * it joins the one in flight, and a quit among them makes the single continuation a quit,
   * which closes the window itself. `onFlushed` runs once, after the flush settled.
   */
  begin(
    window: PrepareWindow,
    { quit }: { quit: boolean },
    onFlushed: (outcome: "close" | "quit") => void,
  ): void {
    if (quit) this.quitWanted = true;
    if (this.beginning) return;
    this.beginning = true;
    const generation = this.generation;
    void this.settle(window).then(() => {
      if (generation !== this.generation) return;
      this.beginning = false;
      const quitting = this.quitWanted;
      this.quitWanted = false;
      onFlushed(quitting ? "quit" : "close");
    });
  }

  /**
   * The user cancelled the quit or the close this flush was held for: its continuation must not
   * run when the flush ends (it would quit again without a new request). The flush itself stays
   * shared; a request made after the cancel starts its own continuation.
   */
  cancel(): void {
    this.generation += 1;
    this.beginning = false;
    this.quitWanted = false;
  }
}
