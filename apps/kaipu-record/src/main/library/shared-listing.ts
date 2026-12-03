/**
 * The renderer's Library list for a synced folder runs once at a time per folder: a call while
 * a listing of the same folder is in flight gets that listing's promise, so renderer polls the
 * provider is too slow to answer cannot pile listings up in main. It lives at the IPC handler,
 * not in `LibraryVault.list()`: tags, rename, the assetId lookup and move must never get an
 * older listing. `folder` returns the synced folder's path, or null for a plain one (never shared).
 */
export class SharedListing {
  private readonly running = new Map<string, Promise<unknown>>();

  constructor(private readonly folder: () => string | null) {}

  run<T>(list: () => Promise<T>): Promise<T> {
    const key = this.folder();
    if (key === null) return list();
    const running = this.running.get(key);
    if (running) return running as Promise<T>;
    const listing = list().finally(() => {
      if (this.running.get(key) === listing) this.running.delete(key);
    });
    this.running.set(key, listing);
    return listing;
  }
}
