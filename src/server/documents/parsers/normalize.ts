/**
 * Canonical normalization for display, word count, and duplicate hashing.
 *
 * This is intentionally conservative: it does not collapse meaningful internal
 * spacing, but it removes platform line-ending differences, trailing spaces,
 * repeated blank lines, and non-breaking spaces.
 */
export function normalizeExtractedText(input: string): string {
  return input
    .normalize("NFC")
    .replace(/^\uFEFF/, "")
    .replace(/\u0000/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/\u00A0/g, " ")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function countCharacters(text: string): number {
  return Array.from(text).length;
}
