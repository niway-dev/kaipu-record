/** Listeners told after a workspace switch commits (a read bound to the old folder stops). */
export class CommittedListeners {
  private readonly listeners = new Set<() => void>();

  add(listener: () => void): void {
    this.listeners.add(listener);
  }

  /** Every listener runs: one that throws is logged and never skips the rest or the caller. */
  run(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch (error) {
        console.error("[workspaces] a committed listener failed", error);
      }
    }
  }
}
