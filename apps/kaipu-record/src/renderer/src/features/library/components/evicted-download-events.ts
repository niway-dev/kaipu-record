import type { EvictedDownloadEvent, EvictedDownloadStatus } from "@shared/types/library-storage";

/**
 * One `library:download-progress` listener for the whole renderer, however many offloaded items
 * are on screen: each event goes to the items that asked for its id. Opened by the first
 * subscriber, closed by the last.
 */
const listeners = new Map<string, Set<(status: EvictedDownloadStatus) => void>>();
let closeChannel: (() => void) | null = null;

function dispatch(event: EvictedDownloadEvent): void {
  for (const listener of listeners.get(event.id) ?? []) listener(event.status);
}

export function subscribeEvictedDownload(
  id: string,
  listener: (status: EvictedDownloadStatus) => void,
): () => void {
  let forId = listeners.get(id);
  if (!forId) listeners.set(id, (forId = new Set()));
  forId.add(listener);
  closeChannel ??= window.electronAPI.onEvictedDownload(dispatch);
  return () => {
    forId.delete(listener);
    if (forId.size === 0) listeners.delete(id);
    if (listeners.size === 0) {
      closeChannel?.();
      closeChannel = null;
    }
  };
}
