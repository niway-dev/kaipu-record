import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import type { EvictedDownloadStatus } from "@shared/types/library-storage";

/**
 * "Download" for an evicted file in a shared library (spec layer 3, AC3;
 * features/synced-workspaces).
 *
 * The download is a plain sequential read of the file in a child process Kaipu can kill: reading
 * a placeholder makes the provider fetch it, and the child is the only thing that waits on the
 * provider. Progress is the file's allocated size over its logical size, read with `stat`, which
 * never touches the data. A read whose allocated size has not grown for `STALL_MS` is killed (the
 * spike saw reads wait behind a running upload), and the item is left as it was.
 */

/** How often the allocated size is read. */
export const POLL_MS = 1_000;
/** How long the allocated size may stay the same before the read is given up. */
export const STALL_MS = 60_000;

export type DownloadStatus = EvictedDownloadStatus;

/** The part of a child process the download uses (so tests need no process). */
export interface DownloadChild {
  kill(signal?: NodeJS.Signals): boolean;
  on(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): this;
  on(event: "error", listener: (error: Error) => void): this;
}

export interface DownloadDeps {
  spawn(path: string): DownloadChild;
  /** Logical and allocated bytes (`st_blocks * 512`); never reads the data. */
  sizes(path: string): Promise<{ size: number; allocated: number }>;
  /** Forget the cached "evicted" answer for this path. */
  invalidate(path: string): void;
  onUpdate(path: string, status: DownloadStatus): void;
}

/** Allocated over logical size as a whole percent; 100 is left for the read ending. */
export function allocatedPercent(allocated: number, size: number): number {
  if (size <= 0) return 0;
  return Math.min(99, Math.max(0, Math.floor((allocated / size) * 100)));
}

interface Running {
  child: DownloadChild;
  timer: NodeJS.Timeout;
  lastAllocated: number;
  lastGrowthAt: number;
  polling: boolean;
  /** Set once the read was ended by Kaipu (stall, cancel, quit): its exit means nothing. */
  ended: boolean;
}

export class EvictedDownloads {
  private readonly running = new Map<string, Running>();

  constructor(private readonly deps: DownloadDeps) {}

  isRunning(path: string): boolean {
    return this.running.has(path);
  }

  /** Starts the read; one per path, so a second call while one runs does nothing. */
  start(path: string): void {
    if (this.running.has(path)) return;
    let child: DownloadChild;
    try {
      child = this.deps.spawn(path);
    } catch {
      this.deps.onUpdate(path, { state: "failed" });
      return;
    }
    const run: Running = {
      child,
      timer: setInterval(() => void this.poll(path), POLL_MS),
      lastAllocated: -1,
      lastGrowthAt: Date.now(),
      polling: false,
      ended: false,
    };
    this.running.set(path, run);
    this.deps.onUpdate(path, { state: "downloading", percent: 0 });
    child.on("exit", (code) => this.exited(path, run, code));
    child.on("error", () => void this.finish(path, run, { state: "failed" }));
  }

  /** Stops the read at the user's request. */
  cancel(path: string): void {
    const run = this.running.get(path);
    if (!run) return;
    this.end(path, run);
    this.deps.onUpdate(path, { state: "idle" });
  }

  /** App quit or workspace switch: every read stops, and nobody is told here; the service tells. */
  killAll(): void {
    for (const [path, run] of this.running) this.end(path, run);
  }

  private end(path: string, run: Running): void {
    run.ended = true;
    clearInterval(run.timer);
    this.running.delete(path);
    run.child.kill("SIGKILL");
  }

  private finish(path: string, run: Running, status: DownloadStatus): void {
    if (run.ended) return;
    run.ended = true;
    clearInterval(run.timer);
    this.running.delete(path);
    this.deps.onUpdate(path, status);
  }

  private exited(path: string, run: Running, code: number | null): void {
    if (run.ended) return;
    if (code !== 0) return this.finish(path, run, { state: "failed" });
    this.deps.invalidate(path);
    // `dd` exited 0, so it read every byte and the provider delivered them. The probe would
    // report "evicted" on its own timeout, so it is not asked: the re-list that follows "done"
    // reads the real state.
    this.finish(path, run, { state: "done" });
  }

  private async poll(path: string): Promise<void> {
    const run = this.running.get(path);
    if (!run) return;
    // Checked before `stat` is awaited: a `stat` the provider never answers must not keep the
    // stall clock from running.
    if (Date.now() - run.lastGrowthAt >= STALL_MS) {
      this.end(path, run);
      this.deps.onUpdate(path, { state: "stalled" });
      return;
    }
    if (run.polling) return;
    run.polling = true;
    try {
      const { size, allocated } = await this.deps.sizes(path);
      if (run.ended) return;
      const now = Date.now();
      if (allocated > run.lastAllocated) run.lastGrowthAt = now;
      run.lastAllocated = Math.max(run.lastAllocated, allocated);
      if (now - run.lastGrowthAt >= STALL_MS) {
        this.end(path, run);
        this.deps.onUpdate(path, { state: "stalled" });
        return;
      }
      this.deps.onUpdate(path, {
        state: "downloading",
        percent: allocatedPercent(allocated, size),
      });
    } catch {
      // A failed stat is one missed reading; the stall clock still runs.
      if (!run.ended && Date.now() - run.lastGrowthAt >= STALL_MS) {
        this.end(path, run);
        this.deps.onUpdate(path, { state: "stalled" });
      }
    } finally {
      run.polling = false;
    }
  }
}

/** The real thing: `dd` reads the file to nowhere, so the provider has to bring the data. */
export function spawnReader(path: string): DownloadChild {
  return spawn("/bin/dd", [`if=${path}`, "of=/dev/null", "bs=1m"], {
    stdio: "ignore",
    windowsHide: true,
  });
}

export async function readSizes(path: string): Promise<{ size: number; allocated: number }> {
  const info = await stat(path);
  return { size: info.size, allocated: info.blocks * 512 };
}
