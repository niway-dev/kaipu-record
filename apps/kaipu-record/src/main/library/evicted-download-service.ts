import type { EvictedDownloadEvent, EvictedDownloadStatus } from "@shared/types/library-storage";
import { EvictedDownloads, type DownloadChild } from "./evicted-download";

export interface EvictedDownloadServiceDeps {
  /** True while the active workspace is a synced one: a plain folder has no "Download". */
  synced(): boolean;
  /** The item's file inside the active vault (never a renderer path), or null when none exists. */
  resolveFile(id: string): Promise<string | null>;
  /** A fresh dataless check (`EvictionCache.isEvicted`). */
  isEvicted(path: string): Promise<boolean>;
  invalidate(path: string): void;
  spawn(path: string): DownloadChild;
  sizes(path: string): Promise<{ size: number; allocated: number }>;
  /** Push an event to every window. */
  publish(event: EvictedDownloadEvent): void;
  /** Re-list the library (`library:changed`): the item is local now. */
  changed(): void;
}

/**
 * "Download" for the IPC layer: the renderer names an item id, main resolves its file inside the
 * active vault, reads it with `EvictedDownloads`, and tells every window how it goes.
 */
export class EvictedDownloadService {
  private readonly ids = new Map<string, string>();
  /** The last progress of each running read, for a window that opens after it began. */
  private readonly progress = new Map<string, EvictedDownloadStatus>();
  private readonly downloads: EvictedDownloads;

  constructor(private readonly deps: EvictedDownloadServiceDeps) {
    this.downloads = new EvictedDownloads({
      spawn: deps.spawn,
      sizes: deps.sizes,
      invalidate: deps.invalidate,
      onUpdate: (path, status) => {
        const id = this.ids.get(path);
        if (id === undefined) return;
        if (status.state === "downloading") this.progress.set(path, status);
        else this.progress.delete(path);
        if (status.state !== "downloading") this.ids.delete(path);
        deps.publish({ id, status });
        if (status.state === "done") deps.changed();
      },
    });
  }

  async start(id: string): Promise<void> {
    if (!this.deps.synced()) throw new Error("download: not a synced workspace");
    const path = await this.deps.resolveFile(id);
    if (path === null) throw new Error("download: no file for this item");
    if (this.downloads.isRunning(path)) return;
    if (!(await this.deps.isEvicted(path))) {
      // Already here (Finder or another window got it first): nothing to read.
      this.deps.publish({ id, status: { state: "done" } });
      this.deps.changed();
      return;
    }
    this.ids.set(path, id);
    this.downloads.start(path);
  }

  /** Where the read for this item stands now: idle unless one is running. */
  async status(id: string): Promise<EvictedDownloadStatus> {
    const path = await this.deps.resolveFile(id);
    return (path !== null && this.progress.get(path)) || { state: "idle" };
  }

  async cancel(id: string): Promise<void> {
    const path = await this.deps.resolveFile(id);
    if (path !== null) this.downloads.cancel(path);
  }

  /**
   * Quit or workspace switch. `notify` (switch) sends idle for each running item first, so a card
   * that outlives the switch stops showing "downloading"; quit has no window left to tell.
   */
  killAll({ notify = false }: { notify?: boolean } = {}): void {
    if (notify) {
      for (const id of this.ids.values()) this.deps.publish({ id, status: { state: "idle" } });
    }
    this.downloads.killAll();
    this.ids.clear();
    this.progress.clear();
  }
}
