import { describe, expect, it } from "vitest";

import { hashNormalizedText } from "@/server/documents/parsers/hash";
import { countCharacters, normalizeExtractedText } from "@/server/documents/parsers/normalize";
import { countWords, countWordsFallback } from "@/server/documents/parsers/word-count";

describe("normalizeExtractedText", () => {
  it("normalizes line endings, trailing spaces, blank lines, and non-breaking spaces", () => {
    const input = "  Dawai  \r\n\r\n\r\nSecond line\t \r\n";
    const result = normalizeExtractedText(input);

    expect(result).toBe("Dawai\n\nSecond line");
  });

  it("removes NUL characters that cannot be stored in PostgreSQL text", () => {
    expect(normalizeExtractedText("one\u0000two")).toBe("onetwo");
  });

  it("produces the same hash for equivalent line endings", () => {
    const lf = normalizeExtractedText("one\ntwo\nthree");
    const crlf = normalizeExtractedText("one\r\ntwo\r\nthree");

    expect(hashNormalizedText(lf)).toBe(hashNormalizedText(crlf));
    expect(hashNormalizedText(lf)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("counts Unicode code points rather than UTF-16 units", () => {
    expect(countCharacters("A😀B")).toBe(3);
  });
});

describe("countWords", () => {
  it("counts words with the ICU segmenter", () => {
    expect(countWords("Hello world")).toBe(2);
    expect(countWords("don't stop")).toBe(2);
    expect(countWords("one two three")).toBe(3);
  });

  it("handles empty text", () => {
    expect(countWords("")).toBe(0);
  });

  it("provides a documented fallback for runtimes without Intl.Segmenter", () => {
    expect(countWordsFallback("Hello world")).toBe(2);
    expect(countWordsFallback("don't stop")).toBe(2);
    expect(countWordsFallback("你好世界")).toBe(1);
  });
});
