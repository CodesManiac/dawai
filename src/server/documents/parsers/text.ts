import { SourceExtractionError } from "@/server/documents/parsers/errors";

/**
 * Decode TXT strictly as UTF-8.
 *
 * A BOM is accepted and removed by the decoder. Invalid byte sequences fail
 * instead of being replaced, and NUL bytes are rejected because they usually
 * indicate a binary file mislabeled as text.
 */
export function extractPlainText(bytes: Uint8Array): string {
  let text: string;

  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (error) {
    throw new SourceExtractionError("invalid_utf8", "Text files must be valid UTF-8.", {
      cause: error,
    });
  }

  if (text.includes("\0")) {
    throw new SourceExtractionError("invalid_utf8", "Text files must not contain NUL bytes.");
  }

  return text;
}
