import { describe, expect, it } from "vitest";
import { recognizedWordsSchema, textOfWords, wordsInReadingOrder } from "@kaipu/domain/schemas";
import { MAX_WORD_CHARS, splitLongWords } from "./split-long-words";

const word = (text: string, rect = { x: 100, y: 10, w: 1200, h: 20 }) => ({
  text,
  rect,
  line: 0,
  confidence: 0.9,
});
const wordsOf = (json: unknown) =>
  (json as { words: Array<ReturnType<typeof word> & { continues?: boolean }> }).words;

describe("splitLongWords", () => {
  it("splits a 1200-char token into 512 + 512 + 176 chunks laid across its box", () => {
    const out = wordsOf(splitLongWords({ version: 1, words: [word("a".repeat(1200))] }));
    expect(out.map((w) => w.text.length)).toEqual([512, 512, 176]);
    expect(out.map((w) => w.rect.x)).toEqual([100, 612, 1124]);
    expect(out.every((w) => w.rect.y === 10 && w.rect.h === 20 && w.line === 0)).toBe(true);
    expect(recognizedWordsSchema.safeParse(out).success).toBe(true);
  });

  it("marks every chunk after the first as continuing the token, so a copy joins them", () => {
    const out = wordsOf(
      splitLongWords({ version: 1, words: [word("a".repeat(1200)), word("short")] }),
    );
    expect(out.map((w) => w.continues)).toEqual([undefined, true, true, undefined]);
    expect(recognizedWordsSchema.safeParse(out).success).toBe(true);
    expect(textOfWords(out)).toBe(`${"a".repeat(1200)} short`);
  });

  it("keeps a token intact through sorting and copying when its box is one pixel wide", () => {
    const token = "a".repeat(1025);
    const out = wordsOf(
      splitLongWords({ version: 1, words: [word(token, { x: 100, y: 10, w: 1, h: 20 })] }),
    );
    expect(textOfWords(wordsInReadingOrder(out as never))).toBe(token);
  });

  it("never cuts a surrogate pair", () => {
    // 511 units, then an emoji (2 units) straddling the 512 boundary.
    const text = "a".repeat(511) + "😀" + "b".repeat(10);
    const out = wordsOf(splitLongWords({ version: 1, words: [word(text)] }));
    expect(out.map((w) => w.text).join("")).toBe(text);
    for (const w of out) {
      expect(w.text.length).toBeLessThanOrEqual(MAX_WORD_CHARS);
      expect(w.text).not.toMatch(/^[\udc00-\udfff]/);
      expect(w.text).not.toMatch(/[\ud800-\udbff]$/);
    }
  });

  it("caps the list at 20 000 words", () => {
    const words = Array.from({ length: 20_005 }, () => word("x"));
    expect(wordsOf(splitLongWords({ version: 1, words }))).toHaveLength(20_000);
  });

  it("leaves a token that fits, and every malformed entry, for the schema to judge", () => {
    const malformed = { text: "", rect: {}, line: -1 };
    const noBox = { text: "z".repeat(600), rect: { x: 0, y: 0, w: 0, h: 5 }, line: 0 };
    const input = { version: 1, words: [word("ok"), malformed, noBox] };
    const out = wordsOf(splitLongWords(input));
    expect(out).toEqual(input.words);
  });

  it("passes anything that is not a words list through untouched", () => {
    for (const value of [null, "text", 3, { version: 1 }, { words: "no" }]) {
      expect(splitLongWords(value)).toBe(value);
    }
  });
});
