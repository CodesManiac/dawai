import { load } from "cheerio/slim";

import { SourceExtractionError } from "@/server/documents/parsers/errors";
import { decodeHtmlBytes } from "@/server/documents/parsers/html-charset";

const NON_CONTENT_SELECTOR =
  "script, style, noscript, template, svg, iframe, object, embed, canvas, head";
const BLOCK_SEPARATOR_SELECTOR =
  "address, article, aside, blockquote, div, dl, dt, dd, fieldset, figcaption, figure, footer, form, h1, h2, h3, h4, h5, h6, header, hr, li, main, nav, ol, p, pre, section, table, tbody, tfoot, thead, tr, ul";
const CELL_SEPARATOR_SELECTOR = "td, th";

/**
 * Extract readable text from an HTML document.
 *
 * Scripts and embedded active content are removed before text is collected.
 * Cheerio parses the document but does not execute scripts. Charset handling is
 * delegated to `decodeHtmlBytes`, which uses native `TextDecoder` with fatal
 * decoding so invalid or unsupported encodings fail rather than silently
 * replacing bytes.
 */
export function extractHtmlText(
  bytes: Uint8Array,
  transportCharset?: string,
): {
  text: string;
  charset: string;
} {
  const decoded = decodeHtmlBytes(bytes, transportCharset);
  let text: string;

  try {
    const $ = load(decoded.text);

    $(NON_CONTENT_SELECTOR).remove();
    $("br").replaceWith("\n");

    $(BLOCK_SEPARATOR_SELECTOR).each((_, element) => {
      $(element).append("\n");
    });

    $(CELL_SEPARATOR_SELECTOR).each((_, element) => {
      $(element).append("\t");
    });

    const body = $("body");
    text = body.length > 0 ? body.text() : $.root().text();
  } catch (error) {
    if (error instanceof SourceExtractionError) {
      throw error;
    }

    throw new SourceExtractionError("malformed_html", "The HTML could not be parsed.", {
      cause: error,
    });
  }

  if (text.trim().length === 0) {
    throw new SourceExtractionError("empty_text", "The HTML page contains no readable text.");
  }

  return {
    text,
    charset: decoded.charset,
  };
}
