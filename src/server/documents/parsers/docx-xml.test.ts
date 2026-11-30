import { describe, expect, it } from "vitest";

import { validateDocxXml } from "@/server/documents/parsers/docx-xml";
import { SourceExtractionError } from "@/server/documents/parsers/errors";
import { validateDocxZip } from "@/server/documents/parsers/docx-zip";
import {
  MAX_DOCX_XML_ATTRIBUTES_PER_ELEMENT,
  MAX_DOCX_XML_DEPTH,
} from "@/server/documents/parsers/limits";
import { buildDocxZip, createDocumentXml } from "@/test/zip-builder";

const encoder = new TextEncoder();

function bytes(xml: string): Uint8Array {
  return encoder.encode(xml);
}

function expectError(action: () => unknown, code: string): void {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(SourceExtractionError);
    expect((error as SourceExtractionError).code).toBe(code);
    return;
  }

  throw new Error("Expected validation to fail.");
}

describe("validateDocxXml", () => {
  it("accepts namespaces, attributes, entities, numeric references, CDATA, and comments", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<!-- a comment -->
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body xml:space="preserve">
    <w:p><w:r><w:t>A &amp; B &lt; C &#65; &#x1F600; 😀</w:t></w:r></w:p>
    <w:p><w:t><![CDATA[raw <text> & stuff]]></w:t></w:p>
    <w:sectPr/>
  </w:body>
</w:document>`;

    expect(() => validateDocxXml(bytes(xml), "word/document.xml")).not.toThrow();
  });

  it("rejects a DOCTYPE declaration", () => {
    const xml = `<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><foo>&xxe;</foo>`;

    expectError(() => validateDocxXml(bytes(xml), "word/document.xml"), "malformed_docx");
  });

  it("rejects an ENTITY declaration without a DOCTYPE", () => {
    expectError(
      () => validateDocxXml(bytes(`<!ENTITY xxe "boom"><foo/>`), "word/document.xml"),
      "malformed_docx",
    );
  });

  it("rejects an unknown named entity", () => {
    expectError(
      () => validateDocxXml(bytes(`<foo>&nbsp;</foo>`), "word/document.xml"),
      "malformed_docx",
    );
  });

  it("rejects an unterminated entity reference", () => {
    expectError(
      () => validateDocxXml(bytes(`<foo>broken &amp</foo>`), "word/document.xml"),
      "malformed_docx",
    );
  });

  it("rejects an invalid character reference", () => {
    expectError(
      () => validateDocxXml(bytes(`<foo>&#xZZ;</foo>`), "word/document.xml"),
      "malformed_docx",
    );
    expectError(
      () => validateDocxXml(bytes(`<foo>&#0;</foo>`), "word/document.xml"),
      "malformed_docx",
    );
  });

  it("rejects mismatched closing tags", () => {
    expectError(
      () => validateDocxXml(bytes(`<foo><bar></foo></bar>`), "word/document.xml"),
      "malformed_docx",
    );
  });

  it("rejects unclosed elements", () => {
    expectError(() => validateDocxXml(bytes(`<foo><bar/>`), "word/document.xml"), "malformed_docx");
  });

  it("rejects multiple root elements", () => {
    expectError(
      () => validateDocxXml(bytes(`<foo/><bar/>`), "word/document.xml"),
      "malformed_docx",
    );
  });

  it("rejects text outside the root element", () => {
    expectError(
      () => validateDocxXml(bytes(`<foo/>trailing`), "word/document.xml"),
      "malformed_docx",
    );
  });

  it("rejects excessive nesting depth", () => {
    const xml = `<r>${"<a>".repeat(MAX_DOCX_XML_DEPTH + 1)}${"</a>".repeat(
      MAX_DOCX_XML_DEPTH + 1,
    )}</r>`;

    expectError(() => validateDocxXml(bytes(xml), "word/document.xml"), "docx_limit_exceeded");
  });

  it("rejects too many attributes on one element", () => {
    const attributes = Array.from(
      { length: MAX_DOCX_XML_ATTRIBUTES_PER_ELEMENT + 1 },
      (_, index) => `a${index}="v"`,
    ).join(" ");

    expectError(
      () => validateDocxXml(bytes(`<foo ${attributes}/>`), "word/document.xml"),
      "docx_limit_exceeded",
    );
  });

  it("rejects duplicate attributes", () => {
    expectError(
      () => validateDocxXml(bytes(`<foo a="1" a="2"/>`), "word/document.xml"),
      "malformed_docx",
    );
  });

  it("rejects an unquoted attribute value", () => {
    expectError(() => validateDocxXml(bytes(`<foo a=1/>`), "word/document.xml"), "malformed_docx");
  });

  it("rejects an attribute without a value", () => {
    expectError(() => validateDocxXml(bytes(`<foo a/>`), "word/document.xml"), "malformed_docx");
  });

  it("rejects a truncated opening tag", () => {
    expectError(() => validateDocxXml(bytes(`<foo a="1"`), "word/document.xml"), "malformed_docx");
  });

  it("rejects a CDATA section outside the root", () => {
    expectError(
      () => validateDocxXml(bytes(`<![CDATA[text]]><foo/>`), "word/document.xml"),
      "malformed_docx",
    );
  });

  it("rejects an invalid CDATA terminator in text", () => {
    expectError(
      () => validateDocxXml(bytes(`<foo>text ]]> more</foo>`), "word/document.xml"),
      "malformed_docx",
    );
  });

  it("rejects an invalid comment", () => {
    expectError(
      () => validateDocxXml(bytes(`<foo><!-- a -- b --></foo>`), "word/document.xml"),
      "malformed_docx",
    );
  });

  it("rejects a non-UTF-8 declaration", () => {
    expectError(
      () =>
        validateDocxXml(
          bytes(`<?xml version="1.0" encoding="UTF-16"?><foo/>`),
          "word/document.xml",
        ),
      "malformed_docx",
    );
  });

  it("rejects invalid UTF-8 bytes", () => {
    expectError(
      () =>
        validateDocxXml(
          new Uint8Array([0x3c, 0x66, 0x6f, 0x6f, 0x3e, 0xff, 0x3c, 0x2f, 0x66, 0x6f, 0x6f, 0x3e]),
          "word/document.xml",
        ),
      "malformed_docx",
    );
  });
});

describe("validateDocxZip XML hardening", () => {
  it("rejects a DOCX document part with a DOCTYPE", () => {
    const document = `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE foo><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body/></w:document>`;

    expectError(() => validateDocxZip(buildDocxZip(document)), "malformed_docx");
  });

  it("rejects a DOCX document part with an unknown entity", () => {
    const document = createDocumentXml(["Hello &xxe;"]);

    expectError(() => validateDocxZip(buildDocxZip(document)), "malformed_docx");
  });

  it("rejects a DOCX document part with malformed XML", () => {
    const document = createDocumentXml(["Hello."]).replace("</w:body>", "");

    expectError(() => validateDocxZip(buildDocxZip(document)), "malformed_docx");
  });

  it("rejects a DOCX document part with excessive nesting", () => {
    const document = `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${"<w:p>".repeat(
      MAX_DOCX_XML_DEPTH + 1,
    )}${"</w:p>".repeat(MAX_DOCX_XML_DEPTH + 1)}</w:body></w:document>`;

    expectError(() => validateDocxZip(buildDocxZip(document)), "docx_limit_exceeded");
  });

  it("still accepts a valid DOCX document part", () => {
    expect(() => validateDocxZip(buildDocxZip(createDocumentXml(["Hello."])))).not.toThrow();
  });
});
