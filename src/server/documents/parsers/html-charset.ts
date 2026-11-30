import { decodeAscii } from "@/server/documents/parsers/bytes";
import { SourceExtractionError } from "@/server/documents/parsers/errors";
import { HTML_CHARSET_SCAN_BYTES } from "@/server/documents/parsers/limits";

type Bom = {
  label: "utf-8" | "utf-16le" | "utf-16be";
};

export type DecodedHtml = {
  text: string;
  charset: string;
};

const META_TAG_PATTERN = /<meta\b[^>]*>/gi;
const CHARSET_ATTRIBUTE_PATTERN = /\bcharset\s*=\s*["']?\s*([^"'\s/>;]+)/i;
const CONTENT_CHARSET_PATTERN = /\bcontent\s*=\s*["'][^"']*charset\s*=\s*([^"'\s;]+)/i;

function detectBom(bytes: Uint8Array): Bom | null {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { label: "utf-8" };
  }

  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { label: "utf-16le" };
  }

  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { label: "utf-16be" };
  }

  return null;
}

function cleanCharsetLabel(value: string): string | null {
  const label = value
    .trim()
    .replace(/^["']|["']$/g, "")
    .trim()
    .toLowerCase();

  return label.length > 0 ? label : null;
}

export function extractCharsetFromContentType(contentType: string | undefined): string | null {
  if (!contentType) {
    return null;
  }

  const match = /\bcharset\s*=\s*("([^"]+)"|'([^']+)'|([^;\s]+))/i.exec(contentType);

  if (!match) {
    return null;
  }

  return cleanCharsetLabel(match[2] ?? match[3] ?? match[4] ?? "");
}

export function extractMetaCharset(bytes: Uint8Array): string | null {
  const prefix = decodeAscii(bytes.subarray(0, Math.min(bytes.length, HTML_CHARSET_SCAN_BYTES)));

  for (const tagMatch of prefix.matchAll(META_TAG_PATTERN)) {
    const tag = tagMatch[0];
    const charsetAttribute = CHARSET_ATTRIBUTE_PATTERN.exec(tag)?.[1];
    const contentCharset = CONTENT_CHARSET_PATTERN.exec(tag)?.[1];
    const label = cleanCharsetLabel(charsetAttribute ?? contentCharset ?? "");

    if (label) {
      return label;
    }
  }

  return null;
}

function createDecoder(label: string): TextDecoder {
  try {
    return new TextDecoder(label, { fatal: true });
  } catch (error) {
    throw new SourceExtractionError(
      "unsupported_charset",
      "The HTML character encoding is not supported.",
      { cause: error },
    );
  }
}

export function decodeHtmlBytes(bytes: Uint8Array, transportCharset?: string): DecodedHtml {
  const bom = detectBom(bytes);
  const declaredLabel = bom
    ? bom.label
    : (extractCharsetFromContentType(transportCharset) ?? extractMetaCharset(bytes));
  const label = declaredLabel ?? "utf-8";
  const decoder = createDecoder(label);

  try {
    return {
      text: decoder.decode(bytes),
      charset: decoder.encoding,
    };
  } catch (error) {
    throw new SourceExtractionError(
      "invalid_encoding",
      declaredLabel
        ? "The HTML content is not valid in its declared character encoding."
        : "The HTML content has no declared encoding and is not valid UTF-8.",
      { cause: error },
    );
  }
}
