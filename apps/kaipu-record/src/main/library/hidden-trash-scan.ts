export interface HiddenTrashFolder {
  id: string;
  path: string;
}

interface CachedHiddenTrash {
  path: string;
  ids: ReadonlySet<string>;
}

export interface HiddenTrashScanTrackerDeps {
  scanFolder(folder: HiddenTrashFolder): Promise<ReadonlySet<string> | null>;
  timeoutMs: number;
  onChanged?: () => void;
}

function sameIds(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}

export class HiddenTrashScanTracker {
  private readonly cached = new Map<string, CachedHiddenTrash>();
  private readonly inFlight = new Map<
    string,
    { late: boolean; promise: Promise<ReadonlySet<string> | null> }
  >();
  private readonly currentPath = new Map<string, string>();

  constructor(private readonly deps: HiddenTrashScanTrackerDeps) {}

  private scanKey(folder: HiddenTrashFolder): string {
    return `${folder.id}\0${folder.path}`;
  }

  private cachedFor(folder: HiddenTrashFolder): ReadonlySet<string> {
    const hit = this.cached.get(folder.id);
    return hit && hit.path === folder.path ? hit.ids : new Set<string>();
  }

  private startScan(folder: HiddenTrashFolder): {
    late: boolean;
    promise: Promise<ReadonlySet<string> | null>;
  } {
    const key = this.scanKey(folder);
    this.currentPath.set(folder.id, folder.path);
    const existing = this.inFlight.get(key);
    if (existing) return existing;
    const entry = { late: false } as {
      late: boolean;
      promise: Promise<ReadonlySet<string> | null>;
    };
    const promise = this.deps
      .scanFolder(folder)
      .catch(() => null)
      .then((ids) => {
        if (ids !== null && this.currentPath.get(folder.id) === folder.path) {
          const previous = this.cachedFor(folder);
          this.cached.set(folder.id, { path: folder.path, ids });
          if (entry.late && !sameIds(previous, ids)) this.deps.onChanged?.();
        }
        return ids;
      })
      .finally(() => {
        if (this.inFlight.get(key) === entry) this.inFlight.delete(key);
      });
    entry.promise = promise;
    this.inFlight.set(key, entry);
    return entry;
  }

  async hiddenIdsForFolder(folder: HiddenTrashFolder): Promise<ReadonlySet<string>> {
    const cached = this.cachedFor(folder);
    const scan = this.startScan(folder);
    let timer: NodeJS.Timeout | undefined;
    try {
      const ids = await Promise.race<ReadonlySet<string> | null>([
        scan.promise,
        new Promise<null>((resolve) => {
          timer = setTimeout(() => {
            scan.late = true;
            resolve(null);
          }, this.deps.timeoutMs);
          timer.unref?.();
        }),
      ]);
      return ids === null ? cached : ids;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
