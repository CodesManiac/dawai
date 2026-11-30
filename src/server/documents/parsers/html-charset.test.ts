import { describe, expect, it } from "vitest";

import { SourceExtractionError } from "@/server/documents/parsers/errors";
import {
  decodeHtmlBytes,
  extractCharsetFromContentType,
  extractMetaCharset,
} from "@/server/documents/parsers/html-charset";

function expectError(action: () => unknown, code: string): void {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(SourceExtractionError);
    expect((error as SourceExtractionError).code).toBe(code);
    return;
  }

  throw new Error("Expected decoding to fail.");
}

describe("HTML charset handling", () => {
  it("parses transport charset values", () => {
    expect(extractCharsetFromContentType("text/html; charset=ISO-8859-1")).toBe("iso-8859-1");
    expect(extractCharsetFromContentType('text/html; charset="windows-1252"')).toBe("windows-1252");
    expect(extractCharsetFromContentType("text/html")).toBeNull();
  });

  it("parses charset and http-equiv meta tags", () => {
    expect(extractMetaCharset(Buffer.from('<meta charset="utf-8">'))).toBe("utf-8");
    expect(
      extractMetaCharset(
        Buffer.from('<meta http-equiv="Content-Type" content="text/html; charset=Shift_JIS">'),
      ),
    ).toBe("shift_jis");
  });

  it("prefers a BOM over a transport charset", () => {
    const bytes = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from("<p>Café</p>", "utf8"),
    ]);
    const result = decodeHtmlBytes(bytes, "text/html; charset=windows-1252");

    expect(result.charset).toBe("utf-8");
    expect(result.text).toBe("<p>Café</p>");
  });

  it("decodes UTF-16LE with a BOM", () => {
    const body = Buffer.from("<p>Hello</p>", "utf16le");
    const bytes = Buffer.concat([Buffer.from([0xff, 0xfe]), body]);
    const result = decodeHtmlBytes(bytes);

    expect(result.charset).toBe("utf-16le");
    expect(result.text).toBe("<p>Hello</p>");
  });

  it("uses the canonical TextDecoder label", () => {
    const result = decodeHtmlBytes(
      Buffer.from("<p>café</p>", "latin1"),
      "text/html; charset=iso-8859-1",
    );

    expect(result.charset).toBe("windows-1252");
    expect(result.text).toContain("café");
  });

  it("rejects unsupported charset labels", () => {
    expectError(
      () => decodeHtmlBytes(Buffer.from('<meta charset="x-not-a-charset"><p>Hello</p>')),
      "unsupported_charset",
    );
  });

  it("rejects bytes that are invalid in the declared encoding", () => {
    expectError(
      () =>
        decodeHtmlBytes(
          Buffer.concat([Buffer.from('<meta charset="utf-8"><p>'), Buffer.from([0xff])]),
        ),
      "invalid_encoding",
    );
  });

  it("rejects invalid UTF-8 when no charset is declared", () => {
    expectError(() => decodeHtmlBytes(Buffer.from([0x3c, 0x70, 0x3e, 0xff])), "invalid_encoding");
  });
});
