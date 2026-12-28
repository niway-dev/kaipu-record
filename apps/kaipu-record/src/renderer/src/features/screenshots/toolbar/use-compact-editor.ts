import { useLayoutEffect, useState, type RefObject } from "react";
import { flushSync } from "react-dom";

/**
 * Below this page width the editor's toolbar folds (mock B3). The editor window floor is 1180,
 * which leaves about 1076 px of page content, and that window must keep the full row (NIW2-351),
 * so the threshold sits under it. Compact is for windows narrower than the floor, down to the
 * image editor's 720×560 minimum.
 */
export const COMPACT_BELOW_PX = 1000;

/**
 * Below this page width (while still above `COMPACT_BELOW_PX`), a toolbar carrying the Inspect
 * mode switch and canvas controls drops secondary action and mode-switch text labels so the
 * capture title keeps its readable 160 px minimum at the 1180 px editor floor (~1076 px content)
 * without folding the tools into Draw and More.
 */
export const TIGHT_TOOLBAR_BELOW_PX = 1240;

export interface EditorToolbarLayout {
  compact: boolean;
  tight: boolean;
}

/**
 * Measures the page width once via a single ResizeObserver and reports both toolbar thresholds:
 * `compact` (< `COMPACT_BELOW_PX`) and `tight` (`COMPACT_BELOW_PX <= width < TIGHT_TOOLBAR_BELOW_PX`).
 */
export function useEditorToolbarLayout(
  ref: RefObject<HTMLElement | null>,
  revision: unknown,
  compactBelow: number = COMPACT_BELOW_PX,
  tightBelow: number = TIGHT_TOOLBAR_BELOW_PX,
): EditorToolbarLayout {
  const [layout, setLayout] = useState<EditorToolbarLayout>({ compact: false, tight: false });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (!entry) return;
      const width = entry.contentRect.width;
      const compact = width > 0 && width < compactBelow;
      const tight = !compact && width > 0 && width < tightBelow;
      flushSync(() =>
        setLayout((prev) =>
          prev.compact === compact && prev.tight === tight ? prev : { compact, tight },
        ),
      );
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, revision, compactBelow, tightBelow]);
  return layout;
}

/**
 * True while the element is narrower than `below` (default `COMPACT_BELOW_PX`), from a
 * ResizeObserver on the page element: it follows what the editor was actually given, not the window. The observer reports
 * the size once as soon as it observes, so the first paint already has the right layout (the
 * update is flushed inside the callback, before the browser paints). Until it reports, and in an
 * environment that never reports (jsdom), the answer is "not compact".
 *
 * `revision` re-observes when the element appears after the first render (the editor draws
 * nothing until its image resolves, so the ref is empty on the first pass).
 */
export function useCompactEditor(
  ref: RefObject<HTMLElement | null>,
  revision: unknown,
  below: number = COMPACT_BELOW_PX,
): boolean {
  return useEditorToolbarLayout(ref, revision, below, below).compact;
}
