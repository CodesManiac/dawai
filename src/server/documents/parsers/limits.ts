/** Product and parser safety limits for Task 004. */

/** Product upload limit: 10 MiB per file. */
export const MAX_FILE_BYTES = 10 * 1024 * 1024;

/** Product extraction limit: 100,000 Unicode code points per source. */
export const MAX_EXTRACTED_CHARACTERS = 100_000;

/** Parser-level guard against pathological PDFs. */
export const MAX_PDF_PAGES = 500;

/** Parser-level DOCX archive guards. */
export const MAX_DOCX_ENTRIES = 2_048;
export const MAX_DOCX_ENTRY_UNCOMPRESSED_BYTES = 16 * 1024 * 1024;
export const MAX_DOCX_TEXT_UNCOMPRESSED_BYTES = 64 * 1024 * 1024;
export const MAX_DOCX_MEDIA_UNCOMPRESSED_BYTES = 64 * 1024 * 1024;
export const MAX_DOCX_COMPRESSION_RATIO = 200;

/** Parser-level DOCX XML guards (entity expansion, nesting, and markup size). */
export const MAX_DOCX_XML_DEPTH = 256;
export const MAX_DOCX_XML_ELEMENTS = 100_000;
export const MAX_DOCX_XML_ATTRIBUTES = 200_000;
export const MAX_DOCX_XML_ATTRIBUTES_PER_ELEMENT = 64;

/** The parser must leave room inside the 60-second processing budget. */
export const MAX_PARSER_DURATION_MS = 55_000;

/** Maximum prefix inspected for an HTML meta charset declaration. */
export const HTML_CHARSET_SCAN_BYTES = 1_024;
