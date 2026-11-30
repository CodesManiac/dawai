import mammoth from "mammoth";

import { SourceExtractionError } from "@/server/documents/parsers/errors";
import { validateDocxZip, type DocxZipSummary } from "@/server/documents/parsers/docx-zip";

export type ExtractedDocx = {
  text: string;
  zip: DocxZipSummary;
};

/**
 * Extract raw text from a DOCX archive.
 *
 * The ZIP container is validated and bounded before Mammoth sees it. Mammoth
 * runs without external file access and only raw text is requested, so embedded
 * HTML or images are never rendered.
 */
export async function extractDocxText(bytes: Uint8Array): Promise<ExtractedDocx> {
  if (
    bytes.length < 4 ||
    bytes[0] !== 0x50 ||
    bytes[1] !== 0x4b ||
    bytes[2] !== 0x03 ||
    bytes[3] !== 0x04
  ) {
    throw new SourceExtractionError("invalid_signature", "The file is not a valid DOCX.");
  }

  const zip = validateDocxZip(bytes);

  try {
    const result = await mammoth.extractRawText({
      buffer: Buffer.from(bytes),
    });

    return {
      text: result.value,
      zip,
    };
  } catch (error) {
    throw new SourceExtractionError("malformed_docx", "The DOCX could not be read.", {
      cause: error,
    });
  }
}
