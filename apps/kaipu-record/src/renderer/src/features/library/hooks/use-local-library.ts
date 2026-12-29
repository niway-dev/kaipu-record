import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { notifyVaultRefusal } from "@renderer/features/library/vault-errors";
import { useTranslations } from "@kaipu/i18n";
import type { LibraryVideo } from "@renderer/features/library/types";
import { reportError } from "@renderer/features/analytics";
import { toLibraryVideo } from "@renderer/features/library/map-item";
import type { CatalogRefreshResult, RemoveLocalCopyResult } from "@shared/types/library-item";
import {
  isAmbiguousIdentityError,
  isItemNotFoundError,
  notifyAmbiguousIdentity,
  notifyRenameOutcome,
} from "@renderer/features/library/rename-outcome";
import { useSyncedLibrary } from "@renderer/features/workspaces/synced-library";
import { useTrashActions, type TrashTarget } from "@renderer/features/library/use-trash-actions";
import { useOrphanHeal } from "./use-orphan-heal";
import { useWebcamThumbnail } from "./use-webcam-thumbnail";

/** The fewest ms between two re-lists started by the window regaining focus (see `anyEvicted`). */
export const FOCUS_RELIST_MIN_INTERVAL_MS = 10_000;
/** A synced workspace is re-listed this often while its Library is open (AC1). */
export const LIBRARY_POLL_INTERVAL_MS = 15_000;
/** A poll still running after this long is abandoned and the next tick may start a fresh one (AC4). */
export const LIBRARY_POLL_ABANDON_MS = 60_000;
/** A poll running this long shows "Checking the folder…": the provider is slow to answer. */
export const LIBRARY_POLL_NOTICE_MS = 5_000;

/** Outside files and the Still copying / Not in the library yet states exist only in a shared library. */
export function gateSyncedStates(videos: LibraryVideo[], syncedLibrary: boolean): LibraryVideo[] {
  if (syncedLibrary) return videos;
  if (!videos.some((v) => v.outside || v.notInLibrary || v.stillCopying)) return videos;
  return videos
    .filter((v) => !v.outside)
    .map(({ notInLibrary: _n, stillCopying: _s, outside: _o, ...rest }) => rest);
}

export interface LocalLibrary {
  videos: LibraryVideo[];
  /** True only until the first list lands; a later re-list never sets it again. */
  isLoading: boolean;
  /** True while a re-list is in flight after the first one; the current list stays visible. */
  isRefreshing: boolean;
  /** True while a poll of a synced workspace has run long enough that the provider looks slow. */
  isCheckingFolder: boolean;
  /** True when the vault couldn't be read — distinct from "vault is empty". Cloud
   *  items from the cached catalog still show, so this drives a banner, not a
   *  blank page (see the Library page). */
  hasError: boolean;
  /** When the cloud catalog was last confirmed (epoch ms), 0 if never, or null
   *  when signed out. */
  catalogVerifiedAt: number | null;
  refresh(): Promise<void>;
  /**
   * Ask main to re-confirm the cloud catalog. Never rejects: a failure resolves as
   * `{ ok: false }`. Main skips a fetch made less than 30 s ago unless `force` is set.
   */
  refreshCloud(force?: boolean): Promise<CatalogRefreshResult>;
  /** The Sync button: a forced cloud check plus a local re-list. */
  sync(): Promise<void>;
  /** Rename by id **and** identity: main follows the item if it moved, never renames another. */
  rename(id: string, assetId: string, title: string): Promise<void>;
  /** Replace a local item's tags by id (main drops unknown ids before writing). */
  setTags(id: string, tagIds: readonly string[]): Promise<void>;
  setFavorite(id: string, assetId: string, favorite: boolean): Promise<void>;
  /** Move a local item to Kaipu's Trash; resolves true when it left the Library. */
  remove(target: TrashTarget): Promise<boolean>;
  /** Permanently delete a local item now (the dialog has already confirmed it). */
  removeNow(target: TrashTarget): Promise<boolean>;
  reveal(id: string): void;
  /** Delete only the local bytes of an asset that also has a verified cloud
   *  copy. Resolves `{ ok: false, reason }` instead of throwing when main
   *  refuses (e.g. a local editing project still needs the file). */
  removeLocalCopy(id: string): Promise<RemoveLocalCopyResult>;
}

export interface LocalLibraryOptions {
  /**
   * Re-list a shared library every `LIBRARY_POLL_INTERVAL_MS` and on focus. The page that shows
   * the Library list sets it, and the detail page sets it only while its shown item is still
   * copying. The editor and export pages never do: each polling instance lists the folder again.
   */
  poll?: boolean;
}

/** Loads + manages the combined local/cloud library via the main process. */
export function useLocalLibrary({
  poll: pollEnabled = false,
}: LocalLibraryOptions = {}): LocalLibrary {
  const t = useTranslations("library");
  const tCommon = useTranslations("common");
  const { moveToTrash, deleteNow } = useTrashActions();
  const [loadedVideos, setVideos] = useState<LibraryVideo[]>([]);
  // Main lists a synced folder's outside files and copy states without reading any flag; this is
  // the gate (AC7): with the shared library off, the Library looks as it did before.
  const syncedLibrary = useSyncedLibrary();
  const videos = useMemo(
    () => gateSyncedStates(loadedVideos, syncedLibrary),
    [loadedVideos, syncedLibrary],
  );
  const [isLoading, setLoading] = useState(true);
  const [isRefreshing, setRefreshing] = useState(false);
  const inFlight = useRef(0);
  // Requests the user asked for: the header spinner follows these, not a stalled background poll.
  const manualInFlight = useRef(0);
  // The first list has landed (or failed): until then a quiet re-list would supersede it.
  const firstListDone = useRef(false);
  // Whether the newest request is a quiet one (a poll or a focus).
  const latestQuiet = useRef(false);
  // Request order: a re-list that started later always read newer state, so only the
  // latest started refresh may write results (an older one resolving last would
  // overwrite a fresh list with a stale one).
  const latest = useRef(0);
  // The latest started re-list. A superseded call awaits it, so `await refresh()` still
  // means "a list at least as new as my call is on screen" (the detail page's retry and
  // the editor routes' re-list rely on that).
  const latestRun = useRef<Promise<void>>(Promise.resolve());
  const [hasError, setHasError] = useState(false);
  const [catalogVerifiedAt, setCatalogVerifiedAt] = useState<number | null>(null);

  // `quiet`: a re-list the user did not ask for (the window regained focus). It still replaces
  // the list when it succeeds, but a failure is not an error toast: a provider that is offline
  // would otherwise raise one on every focus, and it does not turn the page into an error page.
  const runRefresh = useCallback((quiet: boolean): Promise<void> => {
    const seq = ++latest.current;
    latestQuiet.current = quiet;
    const run = relist(seq);
    latestRun.current = run;
    return run;

    async function relist(seq: number): Promise<void> {
      // Stale-while-revalidate: only the first list shows "loading"; a re-list keeps the
      // current videos on screen so open pages (detail, editor home) do not blank.
      inFlight.current += 1;
      // The header spinner means "you asked for this": a quiet re-list (a poll, a focus) skips it.
      let manualPending = !quiet;
      if (manualPending) {
        manualInFlight.current += 1;
        setRefreshing(true);
      }
      const releaseManual = (): void => {
        if (!manualPending) return;
        manualPending = false;
        manualInFlight.current -= 1;
        if (manualInFlight.current === 0) setRefreshing(false);
      };
      let applied = false;
      try {
        const result = await window.electronAPI.listLibraryItems();
        // Superseded: wait for the newer list. Unless nothing has been shown yet and the newer
        // one is a quiet poll, which may fail without showing anything: this result still lands.
        if (seq !== latest.current && !(latestQuiet.current && !firstListDone.current)) {
          // Release this manual refresh's spinner count before waiting on a newer quiet poll
          // that may hang on a stalled provider.
          releaseManual();
          return await latestRun.current;
        }
        applied = true;
        // A quiet re-list that hit a vault error read no local items: keep what is on screen
        // (and keep the focus listener attached) instead of replacing it with a partial list.
        if (quiet && result.vaultError !== null) {
          // Before the first list lands, a quiet failure must not end "loading" on an empty page.
          if (!firstListDone.current) applied = false;
          return;
        }
        // Do NOT blank the list to [] on a vault error — cloud items from the
        // cached catalog are still real data, and blanking would render as the
        // "No recordings yet" empty state, indistinguishable from real data loss.
        setVideos(result.items.map(toLibraryVideo));
        setCatalogVerifiedAt(result.catalogVerifiedAt);
        // A quiet re-list that errored returned above, so here the error flag follows the result.
        setHasError(result.vaultError !== null);
        if (result.vaultError !== null && !quiet) {
          reportError(t("errorRead"), new Error(result.vaultError), {
            context: { phase: "library-list" },
            retry: () => void runRefresh(false),
          });
        }
      } catch (error) {
        if (seq !== latest.current && !(latestQuiet.current && !firstListDone.current)) {
          releaseManual();
          return await latestRun.current;
        }
        // A quiet failure before the first list lands must not end "loading" on an empty page.
        applied = firstListDone.current || !quiet;
        if (!quiet) {
          setHasError(true);
          reportError(t("errorRead"), error, {
            context: { phase: "library-list" },
            retry: () => void runRefresh(false),
          });
        }
      } finally {
        inFlight.current -= 1;
        releaseManual();
        // A dropped result must not end "loading": the newer request is still in flight and
        // will, so the first paint is never an empty list read as "no recordings".
        if (applied) {
          firstListDone.current = true;
          setLoading(false);
        }
      }
    }
  }, []);
  const refresh = useCallback((): Promise<void> => runRefresh(false), [runRefresh]);

  // NIW2-560: the file follows the title, so the item's id can change. Patched by
  // assetId (the identity), not by the old id; main also broadcasts `library:changed`.
  const rename = useCallback(
    async (id: string, assetId: string, title: string): Promise<void> => {
      try {
        const result = await window.electronAPI.renameLocalRecording(id, assetId, title);
        const { recording } = result;
        setVideos((prev) =>
          prev.map((video) =>
            video.assetId === recording.assetId
              ? {
                  ...video,
                  id: recording.id,
                  title: recording.title,
                  thumbnailUrl: recording.thumbnailUrl ?? null,
                }
              : video,
          ),
        );
        // Retry goes straight to main with the same title: it is already saved, so the
        // "title changed" check of the rename field would skip it.
        notifyRenameOutcome(result, { library: t, common: tCommon }, () => {
          void rename(recording.id, recording.assetId, recording.title);
        });
      } catch (error) {
        // A double commit, or the item vanished: the list is stale, not the user's action.
        if (isItemNotFoundError(error)) {
          void refresh();
          return;
        }
        if (isAmbiguousIdentityError(error)) {
          notifyAmbiguousIdentity(t);
          return;
        }
        if (notifyVaultRefusal(error, t)) return;
        reportError(t("errorRename"), error, { context: { id } });
      }
    },
    [refresh, t, tCommon],
  );

  const setTags = useCallback(async (id: string, tagIds: readonly string[]) => {
    try {
      const stored = await window.electronAPI.setItemTags(id, tagIds);
      setVideos((prev) =>
        prev.map((video) => (video.id === id ? { ...video, tagIds: stored } : video)),
      );
    } catch (error) {
      if (notifyVaultRefusal(error, t)) return;
      reportError(t("errorTags"), error, { context: { id } });
    }
  }, []);

  const setFavorite = useCallback(
    async (id: string, assetId: string, favorite: boolean): Promise<void> => {
      try {
        await window.electronAPI.setFavorite(id, assetId, favorite);
        setVideos((prev) =>
          prev.map((video) => (video.assetId === assetId ? { ...video, favorite } : video)),
        );
      } catch (error) {
        if (isItemNotFoundError(error)) {
          void refresh();
          return;
        }
        if (notifyVaultRefusal(error, t)) return;
        reportError(t("errorFavorite"), error, { context: { id, phase: "set-favorite" } });
      }
    },
    [refresh, t],
  );

  const remove = useCallback(
    async (target: TrashTarget): Promise<boolean> => {
      const [outcome] = await moveToTrash([target]);
      if (!outcome?.ok) return false;
      setVideos((prev) => prev.filter((video) => video.assetId !== target.assetId));
      return true;
    },
    [moveToTrash],
  );

  const removeNow = useCallback(
    async (target: TrashTarget): Promise<boolean> => {
      const [outcome] = await deleteNow([target]);
      if (!outcome?.ok) return false;
      setVideos((prev) => prev.filter((video) => video.assetId !== target.assetId));
      return true;
    },
    [deleteNow],
  );

  const reveal = useCallback((id: string) => {
    void window.electronAPI.revealLocalRecording(id);
  }, []);

  // The cloud is optional (not enabled for users yet): a rejected call must never reach an
  // unhandled-rejection handler, and the local list never waits on it.
  const refreshCloud = useCallback(async (force = false): Promise<CatalogRefreshResult> => {
    try {
      return await window.electronAPI.refreshCloudCatalog(force);
    } catch {
      return { ok: false, reason: "network" };
    }
  }, []);

  const sync = useCallback(async () => {
    await Promise.all([refreshCloud(true), refresh()]);
  }, [refreshCloud, refresh]);

  const removeLocalCopy = useCallback(
    async (id: string): Promise<RemoveLocalCopyResult> => {
      const result = await window.electronAPI.removeLocalCopy(id);
      if (result.ok) await refresh();
      return result;
    },
    [refresh],
  );

  // Self-heal recordings whose metadata was never derived from the file (hand-
  // imported, or an interrupted finalize): decode duration + poster and patch the
  // item in place, so a `0:00`, un-editable card fixes itself without a reload.
  const patchHealed = useCallback((healed: LibraryVideo) => {
    setVideos((prev) => prev.map((video) => (video.id === healed.id ? healed : video)));
  }, []);
  const localVideos = useMemo(
    () => videos.filter((v): v is LibraryVideo & { id: string } => v.id !== null),
    [videos],
  );
  useOrphanHeal(localVideos, patchHealed);
  // NIW2-845: the poster of a webcam recording, composed with the bubble. Only the poster
  // fields change, on the item as it is now: the compose ran for a while, and the item may
  // have been renamed or re-listed meanwhile.
  const patchThumbnail = useCallback((updated: LibraryVideo) => {
    setVideos((prev) =>
      prev.map((video) =>
        video.id === updated.id
          ? {
              ...video,
              thumbnailUrl: updated.thumbnailUrl,
              thumbnailNeedsWebcam: updated.thumbnailNeedsWebcam,
            }
          : video,
      ),
    );
  }, []);
  useWebcamThumbnail(localVideos, patchThumbnail);

  useEffect(() => {
    void refresh();
    // Fire-and-forget: re-confirm the cloud catalog against the server on mount, so
    // signing in (or reopening the app) doesn't leave a stale/empty cached catalog
    // showing until the user manually refreshes. Main throttles it (30 s) and, when the
    // catalog really changed, broadcasts `library:changed`, which the listener below turns into a re-list.
    void refreshCloud(false);
    // Re-list when the vault folder changes (Settings → Files), so an open
    // Library page doesn't keep showing the old folder's contents.
    return window.electronAPI.onLibraryChanged(() => void refresh());
  }, [refresh, refreshCloud]);

  // Synced folders: the provider downloads a file on its own, outside the app, and nothing in
  // main watches the folder. While some item still reads "Not downloaded", coming back to the
  // window re-lists, so the page does not stay on a state the file has already left. Nothing is
  // listened to when no item is offloaded, so a plain workspace pays nothing.
  //
  // Each re-list lists the provider's folder in main, which can hang for minutes on a stalled
  // provider, so a focus does not start one while another is running or within
  // `FOCUS_RELIST_MIN_INTERVAL_MS` of the last, and a focus re-list that fails stays quiet.
  const anyEvicted = useMemo(() => videos.some((v) => v.evicted !== undefined), [videos]);
  const lastFocusRelist = useRef(0);
  useEffect(() => {
    // A polling shared library re-lists on focus below; one that does not poll keeps this.
    if (!anyEvicted || (syncedLibrary && pollEnabled)) return;
    const onFocus = (): void => {
      const now = Date.now();
      if (inFlight.current > 0) return;
      if (now - lastFocusRelist.current < FOCUS_RELIST_MIN_INTERVAL_MS) return;
      lastFocusRelist.current = now;
      void runRefresh(true);
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [anyEvicted, syncedLibrary, pollEnabled, runRefresh]);

  // A shared library (AC1, AC4, AC7): other Macs add files and nothing in main watches the
  // folder, so while a page asks for it (`poll`) it re-lists every `LIBRARY_POLL_INTERVAL_MS` and on
  // focus. Polls never overlap: a tick or focus while one runs does nothing, unless that poll
  // has run past `LIBRARY_POLL_ABANDON_MS`, which abandons it (its late result is dropped by
  // the request order in `runRefresh`) so a stalled provider cannot stop polling for good.
  // A poll lists metadata only; the list path never reads the file data of cloud-only files.
  const [isCheckingFolder, setCheckingFolder] = useState(false);
  useEffect(() => {
    if (!syncedLibrary || !pollEnabled) return;
    let token = 0;
    let startedAt: number | null = null;
    let noticeTimer: ReturnType<typeof setTimeout> | undefined;
    const poll = (): void => {
      if (startedAt !== null && Date.now() - startedAt < LIBRARY_POLL_ABANDON_MS) return;
      const mine = ++token;
      startedAt = Date.now();
      clearTimeout(noticeTimer);
      noticeTimer = setTimeout(() => {
        if (token === mine) setCheckingFolder(true);
      }, LIBRARY_POLL_NOTICE_MS);
      void runRefresh(true).finally(() => {
        if (token !== mine) return;
        startedAt = null;
        clearTimeout(noticeTimer);
        setCheckingFolder(false);
      });
    };
    // A hidden window skips its ticks (focus starts a poll when it comes back).
    const tick = (): void => {
      if (!document.hidden) poll();
    };
    const timer = setInterval(tick, LIBRARY_POLL_INTERVAL_MS);
    window.addEventListener("focus", poll);
    return () => {
      token += 1;
      clearInterval(timer);
      clearTimeout(noticeTimer);
      window.removeEventListener("focus", poll);
      setCheckingFolder(false);
    };
  }, [syncedLibrary, pollEnabled, runRefresh]);

  return {
    videos,
    isLoading,
    isRefreshing,
    hasError,
    catalogVerifiedAt,
    isCheckingFolder,
    refresh,
    refreshCloud,
    sync,
    rename,
    setTags,
    setFavorite,
    remove,
    removeNow,
    reveal,
    removeLocalCopy,
  };
}
