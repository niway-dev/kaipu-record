import type { EditorSessionKind } from "@shared/types/electron-api";

/**
 * Which vault items are open in an editor right now, by window (NIW2-560).
 *
 * The video editor holds its source id for its whole lifetime (edit-session autosave, cursor track,
 * `kaipu-media://` source URL), so a rename while it is open would send its next session save to
 * the old companion paths. features/library-file-names makes "no rename while the item is open in
 * the editor" an invariant; this registry is how main enforces it, whatever surface (a Library
 * toast's Retry included) asks for the rename.
 *
 * Pure, no Electron: the IPC wiring lives in `./index.ts`.
 */
/** The slice of Electron's WebContents the registry listens to (a fake emitter in tests). */
export interface EditorOwner {
  id: number;
  once(event: "destroyed", listener: () => void): unknown;
  on(event: "render-process-gone", listener: () => void): unknown;
  on(
    event: "did-start-navigation",
    listener: (details: { isMainFrame: boolean; isSameDocument: boolean }) => void,
  ): unknown;
}

interface Held {
  id: string;
  assetId: string;
  kind: EditorSessionKind;
}

export class EditorSessions {
  /** Owner (webContents id) → the sessions it holds; a list, so two opens count twice. */
  private readonly byOwner = new Map<number, Held[]>();
  /**
   * Owner → how many times it was released (navigated, reloaded, destroyed). A request
   * captures it on arrival; a hold whose owner was released meanwhile is refused, so no
   * hold outlives the page that asked for it. Never deleted: a reset would let a stale
   * request match again.
   */
  private readonly generations = new Map<number, number>();
  private readonly watched = new Set<number>();

  /**
   * Release everything a window holds whenever its page goes away: destroyed, its renderer
   * crashed (`render-process-gone` keeps the WebContents, so nothing else would release),
   * or a main-frame navigation (a reload unmounts nothing). Each release also bumps the
   * generation, so an acquisition still queued for that page is refused. Once per window.
   */
  watch(owner: EditorOwner): void {
    const id = owner.id;
    if (this.watched.has(id)) return;
    this.watched.add(id);
    owner.once("destroyed", () => {
      this.releaseOwner(id);
      this.watched.delete(id);
    });
    owner.on("render-process-gone", () => this.releaseOwner(id));
    owner.on("did-start-navigation", (details) => {
      if (details.isMainFrame && !details.isSameDocument) this.releaseOwner(id);
    });
  }

  generation(owner: number): number {
    return this.generations.get(owner) ?? 0;
  }

  /** `open`, unless the owner was released since `generation` was read. Resolves whether it held. */
  openIfCurrent(
    owner: number,
    generation: number,
    id: string,
    assetId: string,
    kind: EditorSessionKind = "video",
  ): boolean {
    if (generation !== this.generation(owner)) return false;
    this.open(owner, id, assetId, kind);
    return true;
  }

  open(owner: number, id: string, assetId: string, kind: EditorSessionKind = "video"): void {
    const held = this.byOwner.get(owner) ?? [];
    held.push({ id, assetId, kind });
    this.byOwner.set(owner, held);
  }

  close(owner: number, id: string): void {
    const held = this.byOwner.get(owner);
    if (!held) return;
    const index = held.findIndex((h) => h.id === id);
    if (index !== -1) held.splice(index, 1);
    if (held.length === 0) this.byOwner.delete(owner);
  }

  /** Everything a window held: it was closed, reloaded or crashed without unmounting. */
  releaseOwner(owner: number): void {
    this.byOwner.delete(owner);
    this.generations.set(owner, this.generation(owner) + 1);
  }

  /**
   * Open. `exceptOwner` exempts only that window's own screenshot-editor hold (the screenshot
   * editor follows a rename); a video-editor hold, even in the same window, still blocks.
   * A screenshot hold keeps its original id only for release: after a rename it matches by
   * assetId, never by the freed old path, so a new item there is not reported as open.
   */
  isOpen(id: string, assetId: string, exceptOwner?: number): boolean {
    for (const [owner, held] of this.byOwner) {
      if (
        held.some((h) => {
          const matches = h.assetId === assetId || (h.kind !== "screenshot" && h.id === id);
          return matches && !(owner === exceptOwner && h.kind === "screenshot");
        })
      ) {
        return true;
      }
    }
    return false;
  }
}
