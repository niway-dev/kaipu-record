import { useEffect, useRef, type RefObject } from "react";
import {
  recallLibraryView,
  rememberLibraryView,
} from "@renderer/features/library/library-view-memory";

/**
 * Puts the Library's scroll container back where it was for `scope`, once the list has
 * rendered (`ready`), and remembers every scroll after that. Nothing is recorded before
 * the restore: while the list is still empty the browser clamps the position to 0, and
 * recording that would overwrite the place we are about to return to.
 *
 * `anchor` is any element inside the page; the container is the app shell's `<main>`.
 */
export function useRememberedScroll(
  anchor: RefObject<HTMLElement | null>,
  scope: string,
  ready: boolean,
): void {
  const restoredFor = useRef<string | null>(null);

  useEffect(() => {
    const container = anchor.current?.closest("main");
    if (!container || !ready || restoredFor.current === scope) return;
    restoredFor.current = scope;
    container.scrollTop = recallLibraryView(scope).scrollTop;
  }, [anchor, scope, ready]);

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
