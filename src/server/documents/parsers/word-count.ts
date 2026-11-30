/**
 * Word counting uses the runtime's ICU word segmenter when available.
 *
 * The fallback is intentionally documented and approximate: it treats runs of
 * letters/numbers plus internal apostrophes/hyphens as words. It is only used
 * when `Intl.Segmenter` is unavailable, and it does not claim to match ICU for
 * scripts without whitespace-separated words (for example, CJK text).
 */
export function countWords(text: string): number {
  if (text.length === 0) {
    return 0;
  }

  const Segmenter = Intl.Segmenter;

  if (typeof Segmenter === "function") {
    const segmenter = new Segmenter("und", { granularity: "word" });
    let count = 0;

    for (const segment of segmenter.segment(text)) {
      if (segment.isWordLike) {
        count += 1;
      }
    }

    return count;
  }

  return countWordsFallback(text);
}

export function countWordsFallback(text: string): number {
  return text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)?.length ?? 0;
}
