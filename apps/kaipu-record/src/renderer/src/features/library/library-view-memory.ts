import type {
  KindFilter,
  SortKey,
  StorageFilter,
} from "@renderer/features/library/library-filters";

export type LibraryLayout = "grid" | "list";

export interface LibraryViewState {
  kindFilter: KindFilter;
  storageFilter: StorageFilter;
  sortKey: SortKey;
  searchTerm: string;
  tags: readonly string[];
  favoritesOnly: boolean;
  layout: LibraryLayout;
  scrollTop: number;
}

export const DEFAULT_LIBRARY_VIEW: LibraryViewState = {
  kindFilter: "all",
  storageFilter: "all",
  sortKey: "newest",
  searchTerm: "",
  tags: [],
  favoritesOnly: false,
  layout: "grid",
  scrollTop: 0,
};

// Why in memory and per workspace: apps/documentation/src/content/docs/specs/2026-12-03-library-remembers-its-view-design.md
const remembered = new Map<string, LibraryViewState>();

export function recallLibraryView(scope: string): LibraryViewState {
  return remembered.get(scope) ?? DEFAULT_LIBRARY_VIEW;
}

export function rememberLibraryView(scope: string, patch: Partial<LibraryViewState>): void {
  remembered.set(scope, { ...recallLibraryView(scope), ...patch });
}

export function forgetLibraryViews(): void {
  remembered.clear();
}
