---
title: The Library remembers its view
description: Opening an item and coming back keeps the Library's filters, search, sort, tags, layout and scroll, per workspace, for the life of the window.
---

**Status:** GSD spec, shipped in the same PR as the code. Tracker:
[NIW2-942](https://linear.app/niway/issue/NIW2-942) — the Library forgets its filters after opening
an item.

## Summary

Filter the Library, open a video or image, go back: every filter is gone and the list is at the
top. The toolbar state lived in `useState` inside `LibraryPage`, and the page unmounts when an item
opens (the detail page's back button navigates to `/library`, a new mount).

The fix keeps that state outside the page, in a small in-memory store keyed by workspace
(`features/library/library-view-memory.ts`). `useLibraryFilters` reads its initial state from the
store and writes every change back; `useRememberedScroll` restores the scroll position once the list
has rendered.

| #   | Decision                  | Options considered                                               | Chosen, and why                                                                                                                                                                                                                                                                                                              | Assumed?                                            | ADR  |
| --- | ------------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | ---- |
| 1   | What is remembered        | Filters only; filters + layout; filters + layout + scroll        | Filters, search, sort, tags, layout and scroll: "where we left it" means the same list at the same place                                                                                                                                                                                                                     | No, the owner asked to come back "donde lo dejamos" | none |
| 2   | How long it lasts         | Life of the window (memory); across restarts (disk)              | Memory. A filter remembered across a restart can make the Library look like files went missing on launch; the complaint is about navigation                                                                                                                                                                                  | Yes, your call                                      | none |
| 3   | Scope of the memory       | One global state; one per workspace                              | Per workspace: another workspace's search and tag chips describe a different collection                                                                                                                                                                                                                                      | Yes, your call                                      | none |
| 4   | Where the state lives     | URL search params; module-level store; a store library (Zustand) | A module-level `Map`. The back button pushes `/library` with no params, so the URL would need changes on every route to the Library; Zustand adoption is its own tracked decision ([NIW2-875](https://linear.app/niway/issue/NIW2-875)) and should not ride on a bug fix                                                     | Yes, your call                                      | none |
| 5   | When scroll is restored   | On mount; once the list has rendered                             | Once the list has rendered (not loading, the tag list loaded, at least one visible item), and nothing is recorded before that, so the browser's clamp to 0 on an empty list cannot overwrite the saved position. If the filters change before the list could show it, the saved place belongs to another list and is dropped | No, required for C3 to hold                         | none |
| 6   | Tags that no longer exist | Drop them from memory; keep them and hide them                   | Keep the raw ids; the existing `selectedTags` derivation already ignores tags no item carries, so a tag list still loading does not erase the selection                                                                                                                                                                      | No, existing behavior in `useLibraryFilters`        | none |

**Criteria**

- [ ] C1: After opening an item from the Library and going back, the kind filter, storage filter,
      selected tags, search text and sort order are the ones set before.
- [ ] C2: The grid/list layout is kept the same way.
- [ ] C3: The list scrolls back to where it was once it has rendered; the position is not lost to
      the scroll clamp while the list is still empty.
- [ ] C4: Each workspace keeps its own Library state; switching workspaces shows that workspace's
      last state.
- [ ] C5: The state lasts for the life of the window only; an app restart starts from the defaults.

**Open questions:** none blocking; rows 2 to 4 are the owner's to veto.

**Out of scope:** persisting across restarts; remembering state on other list pages (Editor list);
the select-mode selection (it already clears whenever the filters change).

## Failures this must protect against

- **Scroll lost to the empty-list clamp.** On mount the list is empty while the vault loads; the
  browser clamps `scrollTop` to 0 and fires a scroll event. Recording that would replace the saved
  position. The hook records nothing for a scope until it has restored it.
- **Restoring before a remembered tag filter applies.** The tag list loads on every mount, and
  until it does the remembered tag ids match nothing, so the list shows unfiltered. Restoring then
  would land on the long list; when the tags arrive the list narrows, the browser clamps, and the
  clamp is recorded. The page counts the list as ready only once `useTags` reports `loaded`. A failed
  list also counts as loaded: the tags will not come, and waiting would never restore the place.
- **Restoring onto another list.** Remembered filters that match nothing keep the list empty; when
  the person then clears them, the old position would land on a different list. A change of the
  view key (filters, search, sort, raw tag selection, layout) before the restore drops the saved
  position.
- **State leaking between tests.** The store is module-level, so a test that switches to list view
  would leave the next test in list view. Test files that render the Library reset it with
  `forgetLibraryViews()` in `afterEach`.
- **Workspace switch while the Library is open.** The page stays mounted; the hook notices the new
  scope during render and loads that workspace's state. That render is discarded by React, so
  `useRememberedScroll` takes its view baseline in the effect, never during render: a baseline
  taken in the discarded render would hold the old workspace's view and drop the new one's scroll.

## Verification

- Unit: `use-library-filters.test.tsx` (C1, C2, C4), `use-remembered-scroll.test.tsx` (C3).
- C5 holds by construction: the store is a module-level `Map` with no disk write.
- Real app: open the Library, filter, scroll, open an item, go back.
