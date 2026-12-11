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
  private inFlight = false;
  private quitWanted = false;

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
    if (this.inFlight) return;
    this.inFlight = true;
    void this.flush(window).then(() => {
      this.inFlight = false;
      const quitting = this.quitWanted;
      this.quitWanted = false;
      onFlushed(quitting ? "quit" : "close");
    });
  }
}
