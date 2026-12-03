/**
 * State a synced library keeps between listings. Every caller builds its own `LibraryVault`
 * (`currentVault()`, the tag repository, the GIF export), so anything that must outlive one
 * listing lives here, shared by every vault on the same folder for the session. Never on disk.
 */

/** How long a resolved outside-file name is reused (like `EvictionCache`). */
const NAME_TTL_MS = 5_000;
/** Own ids are tiny, but the set is keyed by item and lives for the session. */
const OWN_IDS_CAP = 2_000;

export type CopySample = { size: number; sampledAt: number; copying: boolean };

export class CopyState {
  readonly history = new Map<string, CopySample>();
  private readonly seen = new Set<string>();
  readonly ownIds = new Set<string>();
  private names: { at: number; byStem: Map<string, string> } | null = null;

  noteOwn(id: string): void {
    this.ownIds.add(id);
    if (this.ownIds.size > OWN_IDS_CAP) {
      const oldest = this.ownIds.values().next().value;
      if (oldest !== undefined) this.ownIds.delete(oldest);
    }
  }

  /** Record a sample and mark the path as part of the current listing. */
  sample(path: string, value: CopySample): void {
    this.history.set(path, value);
    this.seen.add(path);
  }

  /** A listing starts: nothing has been seen yet in this round. */
  beginListing(): void {
    this.seen.clear();
  }

  /** A listing ended: forget the paths it did not see (deleted or moved files). */
  prune(): void {
    for (const path of this.history.keys()) if (!this.seen.has(path)) this.history.delete(path);
  }

  /** The stem → file name map of the last listing, or the cached one while it is fresh. */
  cachedNames(now: number): Map<string, string> | null {
    return this.names && now - this.names.at < NAME_TTL_MS ? this.names.byStem : null;
  }

  rememberNames(byStem: Map<string, string>, now: number): void {
    this.names = { at: now, byStem };
  }
}

const states = new Map<string, CopyState>();

/** The shared state for one folder. */
export function copyStateFor(directory: string): CopyState {
  let state = states.get(directory);
  if (!state) {
    state = new CopyState();
    states.set(directory, state);
  }
  return state;
}
