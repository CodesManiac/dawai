export const EXTRACTION_ERROR_CODES = [
  "unsupported_format",
  "file_too_large",
  "empty_input",
  "invalid_signature",
  "malformed_pdf",
  "encrypted_pdf",
  "too_many_pages",
  "malformed_docx",
  "docx_limit_exceeded",
  "invalid_utf8",
  "unsupported_charset",
  "invalid_encoding",
  "malformed_html",
  "malformed_input",
  "empty_text",
  "too_many_characters",
] as const;

export type ExtractionErrorCode = (typeof EXTRACTION_ERROR_CODES)[number];

/**
 * A safe, typed extraction failure.
 *
 * `message` is safe to map to a user-facing failure state. Lower-level parser
 * errors are attached as `cause` for server diagnostics and are never returned
 * directly to the browser.
 */
export class SourceExtractionError extends Error {
  readonly code: ExtractionErrorCode;

  constructor(code: ExtractionErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "SourceExtractionError";
    this.code = code;
  }
}

export function isSourceExtractionError(error: unknown): error is SourceExtractionError {
  return error instanceof SourceExtractionError;
}
