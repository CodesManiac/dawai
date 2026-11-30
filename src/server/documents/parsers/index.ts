import "server-only";

import { extractDocxText } from "@/server/documents/parsers/docx";
import {
  SourceExtractionError,
  isSourceExtractionError,
  type ExtractionErrorCode,
} from "@/server/documents/parsers/errors";
import { hashNormalizedText } from "@/server/documents/parsers/hash";
import { extractHtmlText } from "@/server/documents/parsers/html";
import { MAX_EXTRACTED_CHARACTERS, MAX_FILE_BYTES } from "@/server/documents/parsers/limits";
import { countCharacters, normalizeExtractedText } from "@/server/documents/parsers/normalize";
import { extractPdfText } from "@/server/documents/parsers/pdf";
import { extractPlainText } from "@/server/documents/parsers/text";
import { countWords } from "@/server/documents/parsers/word-count";
import {
  PARSER_FORMATS,
  type ExtractionInput,
  type ExtractionMetadata,
  type ExtractionResult,
} from "@/server/documents/parsers/types";

export type {
  ExtractionInput,
  ExtractionResult,
  ParserFormat,
} from "@/server/documents/parsers/types";
export {
  EXTRACTION_ERROR_CODES,
  SourceExtractionError,
  isSourceExtractionError,
  type ExtractionErrorCode,
} from "@/server/documents/parsers/errors";
export {
  MAX_EXTRACTED_CHARACTERS,
  MAX_FILE_BYTES,
  MAX_PDF_PAGES,
} from "@/server/documents/parsers/limits";
export { countWords, countWordsFallback } from "@/server/documents/parsers/word-count";
export { hashNormalizedText } from "@/server/documents/parsers/hash";
export { normalizeExtractedText } from "@/server/documents/parsers/normalize";

type ParseOutput = {
  text: string;
  metadata: ExtractionMetadata;
};

async function parse(input: ExtractionInput): Promise<ParseOutput> {
  switch (input.format) {
    case "pdf": {
      const result = await extractPdfText(input.bytes);

      return {
        text: result.text,
        metadata: {
          byteLength: input.bytes.byteLength,
          pageCount: result.pageCount,
        },
      };
    }

    case "docx": {
      const result = await extractDocxText(input.bytes);

      return {
        text: result.text,
        metadata: {
          byteLength: input.bytes.byteLength,
          zipEntryCount: result.zip.entryCount,
        },
      };
    }

    case "txt":
      return {
        text: extractPlainText(input.bytes),
        metadata: {
          byteLength: input.bytes.byteLength,
          charset: "utf-8",
        },
      };

    case "html": {
      const result = extractHtmlText(input.bytes, input.htmlCharset);

      return {
        text: result.text,
        metadata: {
          byteLength: input.bytes.byteLength,
          charset: result.charset,
        },
      };
    }
  }
}

/**
 * Extract normalized text, word count, and duplicate hash from a source.
 *
 * This is the Task 004 Phase 1 parser boundary. It does not persist anything,
 * fetch URLs, or call AI providers. Callers must pass a supported format and
 * the untruncated source bytes; over-limit content fails explicitly.
 */
export async function extractSource(input: ExtractionInput): Promise<ExtractionResult> {
  if (!PARSER_FORMATS.includes(input.format)) {
    throw new SourceExtractionError("unsupported_format", "The source format is not supported.");
  }

  if (input.bytes.byteLength === 0) {
    throw new SourceExtractionError("empty_input", "The source is empty.");
  }

  if (input.bytes.byteLength > MAX_FILE_BYTES) {
    throw new SourceExtractionError(
      "file_too_large",
      `Sources may be at most ${Math.floor(MAX_FILE_BYTES / (1024 * 1024))} MiB.`,
    );
  }

  let parsed: ParseOutput;

  try {
    parsed = await parse(input);
  } catch (error) {
    if (isSourceExtractionError(error)) {
      throw error;
    }

    throw new SourceExtractionError("malformed_input", "The source could not be read.", {
      cause: error,
    });
  }

  const text = normalizeExtractedText(parsed.text);

  if (text.length === 0) {
    throw new SourceExtractionError("empty_text", "The source contains no readable text.");
  }

  const characterCount = countCharacters(text);

  if (characterCount > MAX_EXTRACTED_CHARACTERS) {
    throw new SourceExtractionError(
      "too_many_characters",
      `Sources may contain at most ${MAX_EXTRACTED_CHARACTERS.toLocaleString("en-US")} characters.`,
    );
  }

  return {
    format: input.format,
    text,
    wordCount: countWords(text),
    characterCount,
    contentHash: hashNormalizedText(text),
    metadata: parsed.metadata,
  };
}

export function extractionErrorMessage(code: ExtractionErrorCode): string {
  switch (code) {
    case "file_too_large":
      return "This file is larger than the 10 MiB limit.";
    case "too_many_characters":
      return "This source contains more than 100,000 characters.";
    case "too_many_pages":
      return "This PDF contains more than 500 pages.";
    case "invalid_utf8":
      return "Text files must be valid UTF-8.";
    case "unsupported_charset":
      return "This HTML character encoding is not supported.";
    case "invalid_encoding":
      return "This HTML page uses an invalid character encoding.";
    case "encrypted_pdf":
      return "Password-protected PDFs are not supported.";
    case "empty_text":
      return "This source contains no readable text.";
    case "empty_input":
      return "This source is empty.";
    default:
      return "This source could not be read.";
  }
}
