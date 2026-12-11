import { MAX_RECOGNIZED_WORDS } from "@kaipu/domain/schemas";

/** The schema's cap on `word.text` (UTF-16 code units); a longer token is split before parsing. */
export const MAX_WORD_CHARS = 512;

/** Splits `text` into chunks of at most `MAX_WORD_CHARS` code units, never inside a surrogate pair. */
function chunkBounds(text: string): Array<[number, number]> {
  const bounds: Array<[number, number]> = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + MAX_WORD_CHARS, text.length);
    if (end < text.length) {
      const last = text.charCodeAt(end - 1);
      if (last >= 0xd800 && last <= 0xdbff) end -= 1;
    }
    bounds.push([start, end]);
    start = end;
  }
  return bounds;
}

function isSplittable(word: unknown): word is {
  text: string;
  rect: { x: number; y: number; w: number; h: number };
  [key: string]: unknown;
} {
  const w = word as { text?: unknown; rect?: Record<string, unknown> } | null | undefined;
  return (
    typeof w?.text === "string" &&
    w.text.length > MAX_WORD_CHARS &&
    !!w.rect &&
    typeof w.rect === "object" &&
    Number.isFinite(w.rect.x) &&
    Number.isFinite(w.rect.y) &&
    Number.isFinite(w.rect.w) &&
    (w.rect.w as number) > 0 &&
    Number.isFinite(w.rect.h) &&
    (w.rect.h as number) > 0
  );
}

/**
 * Makes a helper's JSON fit the schema where the helper can only be wrong about size: a token
 * longer than the schema allows (a JWT, a base64 blob, a CJK line) is split into proportional
 * chunks, and the list is capped. Everything else is passed through untouched, so a malformed
 * entry still fails the schema and the whole run reads as "unavailable". Never throws.
 */
export function splitLongWords(json: unknown): unknown {
  if (!json || typeof json !== "object") return json;
  const raw = json as { words?: unknown };
  if (!Array.isArray(raw.words)) return json;
  const words: unknown[] = [];
  for (const entry of raw.words) {
    if (!isSplittable(entry)) {
      words.push(entry);
      continue;
    }
    const { x, y, w, h } = entry.rect;
    const len = entry.text.length;
    for (const [start, end] of chunkBounds(entry.text)) {
      const x0 = Math.round(x + (w * start) / len);
      const x1 = Math.round(x + (w * end) / len);
      words.push({
        ...entry,
        text: entry.text.slice(start, end),
        rect: { x: x0, y, w: Math.max(1, x1 - x0), h },
      });
    }
    if (words.length >= MAX_RECOGNIZED_WORDS) break;
  }
  return { ...raw, words: words.slice(0, MAX_RECOGNIZED_WORDS) };
}
