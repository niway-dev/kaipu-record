import { TEXT_LINE_HEIGHT } from "./tools";

// The inline text editor's sizing and placement, shared by both annotation layers.
// Why it grows and how it lines up: features/text-annotations in the docs site.

/** Horizontal padding of the editor, in px; a wrap width adds it on both sides. */
export const TEXT_EDITOR_PAD_X = 4;
const TEXT_EDITOR_PAD_Y = 2;

/** Position and padding of the editor over a label anchored at (x, y) px. */
export function placeTextEditor(
  x: number,
  y: number,
  fontPx: number,
): { left: number; top: number; padding: string } {
  return {
    left: x - TEXT_EDITOR_PAD_X,
    top: y - TEXT_EDITOR_PAD_Y - (fontPx * (TEXT_LINE_HEIGHT - 1)) / 2,
    padding: `${TEXT_EDITOR_PAD_Y}px ${TEXT_EDITOR_PAD_X}px`,
  };
}

/** Size the editor to its text; width only when the label has no wrap width. */
export function fitTextEditor(el: HTMLTextAreaElement, hasWrapWidth: boolean): void {
  if (!hasWrapWidth) {
    el.style.width = "0px";
    el.style.width = `${el.scrollWidth + 1}px`; // +1: room for the caret
    el.scrollLeft = 0;
  }
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight}px`;
}
