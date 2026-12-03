import type {
  KindFilter,
  SortKey,
  StorageFilter,
} from "@renderer/features/library/library-filters";

export type LibraryLayout = "grid" | "list";

/** What the Library toolbar was set to, and where the list was scrolled. */
export interface LibraryViewState {
  kindFilter: KindFilter;
  storageFilter: StorageFilter;
  sortKey: SortKey;
  searchTerm: string;
  /** Selected tag ids (AND), in the order they were picked. */
  tags: readonly string[];
  layout: LibraryLayout;
  scrollTop: number;
}

export const DEFAULT_LIBRARY_VIEW: LibraryViewState = {
  kindFilter: "all",
  storageFilter: "all",
  sortKey: "newest",
  searchTerm: "",
  tags: [],
  layout: "grid",
  scrollTop: 0,
};

/**
 * The Library page unmounts whenever an item opens, so its own state would reset on
 * the way back. This keeps the last state per workspace for the life of the window:
 * opening an item and coming back lands where you left. It is in memory on purpose; a
 * restart starts from the defaults. Keyed by workspace, since another workspace's
 * search and chips describe a different collection.
 */
const remembered = new Map<string, LibraryViewState>();

export function recallLibraryView(scope: string): LibraryViewState {
  return remembered.get(scope) ?? DEFAULT_LIBRARY_VIEW;
}

export function rememberLibraryView(scope: string, patch: Partial<LibraryViewState>): void {
  remembered.set(scope, { ...recallLibraryView(scope), ...patch });
}

/** Tests only. */
export function forgetLibraryViews(): void {
  remembered.clear();
}
