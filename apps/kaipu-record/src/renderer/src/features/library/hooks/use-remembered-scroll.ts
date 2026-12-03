import { useEffect, useRef, type RefObject } from "react";
import {
  recallLibraryView,
  rememberLibraryView,
} from "@renderer/features/library/library-view-memory";

// Why it waits for `ready` and drops the place on a `view` change: decision 5 in
// apps/documentation/src/content/docs/specs/2026-12-03-library-remembers-its-view-design.md
export function useRememberedScroll(
  anchor: RefObject<HTMLElement | null>,
  scope: string,
  ready: boolean,
  view: string,
): void {
  const restoredFor = useRef<string | null>(null);
  // Set in the effect, never in render: a render React discards (the workspace switch
  // in useLibraryFilters) would otherwise leave the old workspace's view here.
  const viewAtStart = useRef<{ scope: string; view: string } | null>(null);

  useEffect(() => {
    const container = anchor.current?.closest("main");
    if (!container || restoredFor.current === scope) return;
    if (viewAtStart.current?.scope !== scope) viewAtStart.current = { scope, view };
    if (view !== viewAtStart.current.view) {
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
