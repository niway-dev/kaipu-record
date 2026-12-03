import { useEffect, useRef, type RefObject } from "react";
import {
  recallLibraryView,
  rememberLibraryView,
} from "@renderer/features/library/library-view-memory";

/**
 * Restores the scroll of the shell's `<main>` (found from `anchor`) for `scope` once the
 * list is `ready`, then records every scroll. `view` identifies the filters and layout:
 * if it changes before the list could be shown, the saved place belongs to another list
 * and is dropped. Why nothing is recorded before the restore: see decision 5 in
 * apps/documentation/src/content/docs/specs/2026-12-03-library-remembers-its-view-design.md
 */
export function useRememberedScroll(
  anchor: RefObject<HTMLElement | null>,
  scope: string,
  ready: boolean,
  view: string,
): void {
  const restoredFor = useRef<string | null>(null);
  const viewAtMount = useRef({ scope, view });
  if (viewAtMount.current.scope !== scope) viewAtMount.current = { scope, view };

  useEffect(() => {
    const container = anchor.current?.closest("main");
    if (!container || restoredFor.current === scope) return;
    if (view !== viewAtMount.current.view) {
      restoredFor.current = scope;
      rememberLibraryView(scope, { scrollTop: container.scrollTop });
      return;
    }
    if (!ready) return;
    restoredFor.current = scope;
    container.scrollTop = recallLibraryView(scope).scrollTop;
  }, [anchor, scope, ready, view]);

  useEffect(() => {
    const container = anchor.current?.closest("main");
    if (!container) return;
    const onScroll = (): void => {
      if (restoredFor.current !== scope) return;
      rememberLibraryView(scope, { scrollTop: container.scrollTop });
    };
    container.addEventListener("scroll", onScroll, { passive: true });
    return () => container.removeEventListener("scroll", onScroll);
  }, [anchor, scope]);
}
