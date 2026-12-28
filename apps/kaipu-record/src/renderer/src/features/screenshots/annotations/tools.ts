/**
 * Annotation tool model — the tools, the colour palette, stroke widths, and text
 * sizes. Pure data (no React/DOM). The colours are concrete drawing values used
 * later by the canvas, so they live here as the single source of truth (the
 * accent colours intentionally mirror the brand accents).
 */

export const ANNOTATION_TOOLS = [
  "select",
  "pen",
  "box",
  "arrow",
  "text",
  "step",
  "blur",
  "crop",
] as const;
/**
 * The "Select text" tool (`image-text`, NIW2-705). Not in ANNOTATION_TOOLS on purpose: it
 * draws nothing, and the toolbar adds it only when the flag is on, so everything that walks
 * the list (the toolbar with the flag off) is untouched.
 */
export const TEXT_SELECT_TOOL = "selectText" as const;
export type AnnotationTool = (typeof ANNOTATION_TOOLS)[number] | typeof TEXT_SELECT_TOOL;

/**
 * Gaussian blur radius (px, in the display coordinate space) for the FLAG-OFF preview
 * and export only; the export scales it like strokes so it matches the preview. A
 * gaussian blur is partly reversible, so it is not a redaction. Canvas mode
 * (`image-canvas`) does not use it: there a blur is the destructive block redaction in
 * `redaction.ts`, baked into the image's pixels at save (features/image-editor-canvas).
 */
export const BLUR_STD = 12;

export type ColorNameKey =
  | "colorPink"
  | "colorBlack"
  | "colorWhite"
  | "colorYellow"
  | "colorRed"
  | "colorGreen"
  | "colorPurple";

export interface AnnotationColor {
  /** i18n key (under the `screenshots` namespace) for this swatch's a11y name. */
  nameKey: ColorNameKey;
  value: string;
}

// Pink (the brand accent) leads, so it's the default swatch — a fresh annotation
// uses ANNOTATION_COLORS[0] (see use-annotation-tools). Black-by-default felt dull.
export const ANNOTATION_COLORS: AnnotationColor[] = [
  { nameKey: "colorPink", value: "#f6055c" },
  { nameKey: "colorBlack", value: "#1a1a1a" },
  { nameKey: "colorWhite", value: "#f5f5f5" },
  { nameKey: "colorYellow", value: "#eab308" },
  { nameKey: "colorRed", value: "#ef4444" },
  { nameKey: "colorGreen", value: "#22c55e" },
  { nameKey: "colorPurple", value: "#a855f7" },
];

/** Stroke widths in px; the array index is the stored stroke level (0–2). */
export const STROKE_WIDTHS = [2, 3.4, 5.4] as const;

/** Text-size labels; the array index is the stored size level (0–3). */
export const TEXT_SIZES = ["XS", "S", "M", "L"] as const;

/**
 * Text pixel size per size index — the single source for both the inline input
 * and the rendered SVG text. Index lines up with TEXT_SIZES. Starts small (XS/S)
 * because a fresh label defaulting to a large size felt oversized.
 */
export const TEXT_PX = [14, 19, 27, 37] as const;

/** Step badge DIAMETER in display px per size index; lines up with TEXT_SIZES labels. */
export const STEP_PX = [22, 28, 36, 46] as const;

/** Diameter in display px of a badge at size index `size` — the single lookup for the preview,
 * hit test, handle box, canvas bounds and export, so they cannot disagree. */
export function stepDiameterPx(size: number): number {
  return STEP_PX[size] ?? STEP_PX[1]!;
}

/** Font stack of the number in a step badge — a clean sans, unlike the hand font. */
export const STEP_FONT =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif";

/** Ink (the NUMBER only; the ring is always white) for a badge filled with `color`: dark on light
 * fills, white otherwise.
 * Threshold 0.3: green (#22c55e, luminance 0.41) gives white only 2.3:1 but dark 7.6:1, and
 * yellow and white are lighter still. Pink, red and purple (about 0.21) keep white at ~4:1. */
export function stepInk(color: string): string {
  const hex = color.trim().replace(/^#/, "");
  const full =
    hex.length === 3
      ? hex
          .split("")
          .map((c) => c + c)
          .join("")
      : hex;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return "#ffffff";
  const lin = (i: number): number => {
    const v = parseInt(full.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const lum = 0.2126 * lin(0) + 0.7152 * lin(2) + 0.0722 * lin(4);
  return lum > 0.3 ? "#1a1a1a" : "#ffffff";
}

/** Ring stroke width of a badge of diameter `d`. */
export function stepRingPx(d: number): number {
  return Math.max(1.5, d * 0.07);
}

/** Badge ring colour: white on every fill, so a badge reads over dark and light parts of a shot. */
export const STEP_RING_COLOR = "#ffffff";
/** Dark hairline just outside the white ring (px, alpha), the mock's `0 0 0 3px rgba(0,0,0,.35)`. */
export const STEP_HAIRLINE_PX = 1;
export const STEP_HAIRLINE_ALPHA = 0.35;
/** Soft drop shadow under a badge (px, px std deviation, alpha): mock `0 4px 10px rgba(0,0,0,.45)`. */
export const STEP_SHADOW_DY = 4;
export const STEP_SHADOW_STD = 5;
export const STEP_SHADOW_ALPHA = 0.45;
/** Accent ring width outside the white ring of a selected badge (px). Preview only. */
export const STEP_SELECTED_RING_PX = 2;

/** Font size of the number in a badge of diameter `d` showing `n` (two digits shrink). */
export function stepFontPx(d: number, n: number): number {
  return d * (n < 10 ? 0.55 : 0.42);
}

/**
 * The hand-drawn font stack for text annotations — single source for the live
 * preview and the export compositor so they never diverge. Single-quoted family
 * names are valid in CSS, a React `style`, and a double-quoted SVG `font-family`
 * attribute alike.
 */
export const HAND_FONT = "Caveat, 'Comic Sans MS', 'Segoe Print', cursive";

/** Line-height multiple for multi-line text annotations — matches the `dy` between
 * rendered tspans and the exported SVG so preview and export never diverge. */
export const TEXT_LINE_HEIGHT = 1.3;

/**
 * The font size an annotation is drawn at, in px.
 *
 * `size` is an INDEX into TEXT_PX — the XS/S/M/L presets. `fontPx` is a free value set
 * by dragging a corner, and it wins when present, which is what makes a corner drag
 * continuous instead of snapping between four levels. Absent on every label saved
 * before corners scaled, so those keep their preset and nothing migrates.
 */
export function resolveFontPx(size: number, fontPx?: number): number {
  if (fontPx !== undefined && Number.isFinite(fontPx) && fontPx > 0) return fontPx;
  return TEXT_PX[size] ?? TEXT_PX[1]!;
}

/**
 * The display lines of a text annotation — THE entry point, deliberately the only one.
 *
 * A newline is inserted with Alt/Shift+Enter while editing (plain Enter commits). Given
 * a font size and a wrap width, lines also break by whole words to fit the box. A word
 * that cannot fit on a line of its own is broken mid-letter, like CSS
 * `overflow-wrap: anywhere`: the alternative is a line running past the box that the
 * selection outline, the hit-test and the export all measure from — a label whose text
 * visibly escapes its own frame. Without a width it breaks only on the user's newlines.
 *
 * This absorbed `wrapText`, which used to sit on top of it. A pair where one function
 * ignores the width is a pair a caller gets wrong, and the video editor's renderer did
 * exactly that — reaching for the narrower one and silently dropping every wrap.
 */
export function textLines(text: string, fs?: number, maxWidthPx?: number): string[] {
  const hard = text.split("\n");
  if (!fs || !maxWidthPx || maxWidthPx <= 0) return hard;
  const maxChars = Math.max(1, Math.floor(maxWidthPx / (fs * CHAR_ADVANCE)));
  const out: string[] = [];
  for (const line of hard) {
    let current = "";
    for (const word of line.split(" ")) {
      // Too long to ever fit a line. Like CSS `overflow-wrap: break-word` (and the
      // inline editor's own textarea), give it a fresh line first, then break it
      // every `maxChars` — so only the part that truly does not fit gets split.
      let rest = word;
      if (rest.length > maxChars && current !== "") {
        out.push(current);
        current = "";
      }
      while (rest.length > maxChars) {
        out.push(rest.slice(0, maxChars));
        rest = rest.slice(maxChars);
      }
      if (current === "") {
        current = rest;
      } else if (`${current} ${rest}`.length <= maxChars) {
        current += ` ${rest}`;
      } else {
        out.push(current); // the next word does not fit — wrap, never split it
        current = rest;
      }
    }
    out.push(current); // trailing content, and preserves an empty hard line
  }
  return out;
}

/** Approximate advance (px) of one glyph in the hand font at size `fs`. Used to turn
 * a pixel wrap-width into a character budget and to size the box from a line length —
 * one factor so wrapping, the box, hit-test and export all agree. */
const CHAR_ADVANCE = 0.55;

/**
 * Pixel bounds of a rendered text annotation — the single source for the selection
 * outline, the hit box, the resize handles and the export. With a wrap width the box
 * IS that width and the height comes from the wrapped line count; without one, width
 * comes from the longest line. Height always from the line count × line height.
 */
export function textBoxPx(text: string, fs: number, maxWidthPx?: number): { w: number; h: number } {
  const lines = textLines(text, fs, maxWidthPx);
  const h = lines.length * fs * TEXT_LINE_HEIGHT;
  if (maxWidthPx && maxWidthPx > 0) return { w: maxWidthPx, h };
  const longest = lines.reduce((max, line) => Math.max(max, line.length), 0);
  return { w: longest * fs * CHAR_ADVANCE, h };
}

/**
 * Keep a dragged font size usable: never invisible, never past the frame.
 *
 * Lives here rather than with the handles because it falls back to the preset table,
 * and that table has exactly one owner — see `one-owner.test.ts`.
 */
export function clampFontPx(px: number): number {
  if (!Number.isFinite(px)) return TEXT_PX[1]!;
  return Math.min(400, Math.max(6, Math.round(px)));
}
