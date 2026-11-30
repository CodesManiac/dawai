export const PARSER_FORMATS = ["pdf", "docx", "txt", "html"] as const;

export type ParserFormat = (typeof PARSER_FORMATS)[number];

export type ExtractionInput = {
  format: ParserFormat;
  bytes: Uint8Array;
  /**
   * Transport-level charset for HTML, from the HTTP Content-Type header.
   * A BOM takes precedence, followed by this value, then the HTML meta tag.
   */
  htmlCharset?: string;
};

export type ExtractionMetadata = {
  byteLength: number;
  pageCount?: number;
  zipEntryCount?: number;
  charset?: string;
};

export type ExtractionResult = {
  format: ParserFormat;
  /** Normalized extracted text. The original text is never truncated. */
  text: string;
  wordCount: number;
  characterCount: number;
  /** Lowercase SHA-256 of the normalized UTF-8 text. */
  contentHash: string;
  metadata: ExtractionMetadata;
};
