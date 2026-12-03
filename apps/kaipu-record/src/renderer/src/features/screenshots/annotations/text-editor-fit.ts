import { TEXT_LINE_HEIGHT } from "./tools";

/**
 * The inline text editor both annotation layers overlay on a label (a real `<textarea>`).
 * Kept here, once, because the screenshot and video editors each carried their own copy and
 * a fix to one kept missing the other (see the text-annotations feature doc).
 */

/** Inner padding of the inline text editor, in px. */
export const TEXT_EDITOR_PAD_X = 4;
export const TEXT_EDITOR_PAD_Y = 2;

/**
 * How far to pull the editor up and left of the label's anchor, so the typed glyphs sit where
 * the committed label draws them: the editor's padding, plus the half-leading CSS puts above
 * its first line (the SVG label hangs from its y with no leading above it).
 */
export function textEditorOffset(fontPx: number): {
  left: number;
  top: number;
} {
  return {
    left: TEXT_EDITOR_PAD_X,
    top: TEXT_EDITOR_PAD_Y + (fontPx * (TEXT_LINE_HEIGHT - 1)) / 2,
  };
}

/**
 * Size the inline text editor to its content, so nothing typed scrolls out of view.
 *
 * Height always follows the lines. Width follows the longest line only when the label has
 * no wrap width: such a label never wraps (see textLines), so the editor grows sideways
 * without limit, as the committed label will. A textarea left without a width falls back to
 * its 20-column default and, with wrap off, scrolls the start of a long line out of sight.
 * Width and height are scrollWidth/scrollHeight, which include the padding, so the editor's
 * CSS must use `box-sizing: border-box`.
 */
export function fitTextEditor(el: HTMLTextAreaElement, hasWrapWidth: boolean): void {
  if (!hasWrapWidth) {
    el.style.width = "0px";
    // +1 keeps the caret after the last glyph inside the box.
    el.style.width = `${el.scrollWidth + 1}px`;
    el.scrollLeft = 0;
  }
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight}px`;
}
