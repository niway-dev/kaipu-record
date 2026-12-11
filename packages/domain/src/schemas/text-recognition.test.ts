import { describe, expect, it } from "vitest";

import {
  recognizedWordsSchema,
  textOfWords,
  wordsInReadingOrder,
  keepWords,
  wordsOutsideRects,
  type RecognizedWord,
} from "./text-recognition";

const word = (text: string, line: number, x: number, w = 10): RecognizedWord => ({
  text,
  line,
  rect: { x, y: line * 20, w, h: 10 },
  confidence: 0.9,
});

describe("wordsOutsideRects", () => {
  it("removes a word that overlaps a rect and keeps the others", () => {
    const hit = word("secret", 0, 0);
    const miss = word("public", 0, 100);
    expect(wordsOutsideRects([hit, miss], [{ x: 5, y: 0, w: 10, h: 10 }])).toEqual([miss]);
  });

  it("keeps a word that only touches the edge of a rect", () => {
    const touching = word("edge", 0, 0);
    expect(wordsOutsideRects([touching], [{ x: 10, y: 0, w: 10, h: 10 }])).toEqual([touching]);
  });

  it("treats a zero-size rect as a point: inside a word removes it, on its edge does not", () => {
    const w = word("point", 0, 0);
    expect(wordsOutsideRects([w], [{ x: 5, y: 5, w: 0, h: 0 }])).toEqual([]);
    expect(wordsOutsideRects([w], [{ x: 0, y: 5, w: 0, h: 0 }])).toEqual([w]);
  });

  it("returns the same array when there are no rects", () => {
    const words = [word("a", 0, 0)];
    expect(wordsOutsideRects(words, [])).toBe(words);
  });
});

describe("wordsInReadingOrder", () => {
  it("sorts by line, then by x", () => {
    const a = word("a", 1, 50);
    const b = word("b", 0, 80);
    const c = word("c", 0, 10);
    const d = word("d", 1, 5);
    expect(wordsInReadingOrder([a, b, c, d])).toEqual([c, b, d, a]);
  });

  it("does not mutate its input", () => {
    const input = [word("b", 1, 0), word("a", 0, 0)];
    const copy = [...input];
    const output = wordsInReadingOrder(input);
    expect(input).toEqual(copy);
    expect(output).not.toBe(input);
  });
});

describe("wordsInReadingOrder and split tokens", () => {
  it("keeps the chunks of a token together when another word sits between them", () => {
    const head = word("head", 0, 0);
    const tail: RecognizedWord = { ...word("tail", 0, 20), continues: true };
    const other = word("other", 0, 10);
    const ordered = wordsInReadingOrder([head, tail, other]);
    expect(textOfWords(ordered)).toBe("headtail other");
  });
});

describe("keepWords", () => {
  const head = word("head", 0, 10, 1);
  const tail: RecognizedWord = { ...word("tail", 0, 11, 1), continues: true };
  // Its box ends where the head's begins but sits lower, so a redaction hits only the head.
  const prefix: RecognizedWord = {
    ...word("prefix", 0, 0, 11),
    rect: { x: 0, y: 20, w: 11, h: 10 },
  };

  it("keeps `continues` while the previous chunk is kept", () => {
    expect(keepWords([head, tail], () => true)).toEqual([head, tail]);
  });

  it("makes a continuation whose head was dropped a word of its own, even when boxes touch", () => {
    const kept = keepWords([prefix, head, tail], (w) => w !== head);
    expect(kept.map((w) => w.continues)).toEqual([undefined, undefined]);
    expect(textOfWords(kept)).toBe("prefix tail");
  });

  it("does the same through wordsOutsideRects", () => {
    const kept = wordsOutsideRects([prefix, head, tail], [{ x: 10, y: 0, w: 0.5, h: 10 }]);
    expect(textOfWords(kept)).toBe("prefix tail");
  });
});

describe("textOfWords", () => {
  it("joins a line with spaces and lines with a newline", () => {
    expect(textOfWords([word("one", 0, 0), word("two", 0, 20), word("three", 1, 0)])).toBe(
      "one two\nthree",
    );
  });

  it("is empty for no words", () => {
    expect(textOfWords([])).toBe("");
  });

  it("joins the chunks of one split token without a separator", () => {
    const chunk = (text: string, x: number): RecognizedWord => ({
      ...word(text, 0, x),
      continues: true,
    });
    expect(
      textOfWords([word("token=", 0, 0), chunk("abc", 10), chunk("def", 20), word("end", 0, 40)]),
    ).toBe("token=abcdef end");
  });

  it("ignores `continues` on the first word of a line", () => {
    expect(textOfWords([word("one", 0, 0), { ...word("two", 1, 0), continues: true }])).toBe(
      "one\ntwo",
    );
  });
});

describe("recognizedWordsSchema", () => {
  it("accepts a valid word", () => {
    expect(recognizedWordsSchema.safeParse([word("ok", 0, 0)]).success).toBe(true);
  });

  it("rejects a negative width", () => {
    const bad = { ...word("x", 0, 0), rect: { x: 0, y: 0, w: -1, h: 1 } };
    expect(recognizedWordsSchema.safeParse([bad]).success).toBe(false);
  });

  it("rejects a confidence above 1", () => {
    expect(recognizedWordsSchema.safeParse([{ ...word("x", 0, 0), confidence: 1.1 }]).success).toBe(
      false,
    );
  });

  it("rejects empty text", () => {
    expect(recognizedWordsSchema.safeParse([{ ...word("x", 0, 0), text: "" }]).success).toBe(false);
  });
});
