import { describe, expect, it } from "vitest";

import { validateDocxZip } from "@/server/documents/parsers/docx-zip";
import { SourceExtractionError } from "@/server/documents/parsers/errors";
import {
  CONTENT_TYPES_XML,
  DOCUMENT_RELS_XML,
  buildDocxZip,
  buildZip,
  createDocumentXml,
} from "@/test/zip-builder";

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

describe("validateDocxZip", () => {
  it("accepts stored and deflated DOCX archives", () => {
    const document = createDocumentXml(["Hello."]);

    expect(validateDocxZip(buildDocxZip(document)).entryCount).toBe(3);
    expect(validateDocxZip(buildDocxZip(document, { method: 8 })).entryCount).toBe(3);
  });

  it("rejects a missing document part", () => {
    const bytes = buildZip([{ name: "[Content_Types].xml", data: CONTENT_TYPES_XML }]);

    expectError(() => validateDocxZip(bytes), "malformed_docx");
  });

  it("rejects a missing content-types part", () => {
    const bytes = buildZip([{ name: "word/document.xml", data: createDocumentXml(["Hello."]) }]);

    expectError(() => validateDocxZip(bytes), "malformed_docx");
  });

  it("rejects path traversal names", () => {
    const bytes = buildZip([
      { name: "[Content_Types].xml", data: CONTENT_TYPES_XML },
      { name: "word/../evil.xml", data: "evil" },
      { name: "word/document.xml", data: createDocumentXml(["Hello."]) },
    ]);

    expectError(() => validateDocxZip(bytes), "malformed_docx");
  });

  it("rejects duplicate names", () => {
    const bytes = buildZip([
      { name: "[Content_Types].xml", data: CONTENT_TYPES_XML },
      { name: "word/document.xml", data: createDocumentXml(["One."]) },
      { name: "word/document.xml", data: createDocumentXml(["Two."]) },
    ]);

    expectError(() => validateDocxZip(bytes), "malformed_docx");
  });

  it("rejects encrypted entries", () => {
    const bytes = buildDocxZip(createDocumentXml(["Hello."]), {
      extraEntries: [{ name: "word/secret.xml", data: "secret", flags: 0x1 }],
    });

    expectError(() => validateDocxZip(bytes), "malformed_docx");
  });

  it("rejects unsupported compression methods", () => {
    const bytes = buildDocxZip(createDocumentXml(["Hello."]), {
      extraEntries: [
        {
          name: "word/unknown.bin",
          data: "data",
          method: 99 as unknown as 8,
        },
      ],
    });

    expectError(() => validateDocxZip(bytes), "malformed_docx");
  });

  it("rejects ZIP64 sentinel sizes", () => {
    const bytes = buildDocxZip(createDocumentXml(["Hello."]), {
      extraEntries: [
        {
          name: "word/zip64.xml",
          data: "small",
          declaredUncompressedSize: 0xffffffff,
        },
      ],
    });

    expectError(() => validateDocxZip(bytes), "docx_limit_exceeded");
  });

  it("rejects unsafe compression ratios", () => {
    const bytes = buildDocxZip(createDocumentXml(["Hello."]), {
      extraEntries: [
        {
          name: "word/bomb.xml",
          data: Buffer.alloc(1024 * 1024, "a"),
          method: 8,
        },
      ],
    });

    expectError(() => validateDocxZip(bytes), "docx_limit_exceeded");
  });

  it("rejects declared sizes that do not match actual inflation", () => {
    const bytes = buildDocxZip(createDocumentXml(["Hello."]), {
      extraEntries: [
        {
          name: "word/lying.xml",
          data: "short",
          declaredUncompressedSize: 100,
        },
      ],
    });

    expectError(() => validateDocxZip(bytes), "malformed_docx");
  });

  it("rejects entries above the per-entry uncompressed limit", () => {
    const bytes = buildDocxZip(createDocumentXml(["Hello."]), {
      extraEntries: [
        {
          name: "word/huge.xml",
          data: "small",
          declaredUncompressedSize: 17 * 1024 * 1024,
        },
      ],
    });

    expectError(() => validateDocxZip(bytes), "docx_limit_exceeded");
  });

  it("rejects a failed CRC", () => {
    const bytes = buildDocxZip(createDocumentXml(["Hello."]), {
      extraEntries: [
        {
          name: "word/bad-crc.xml",
          data: "data",
          declaredCrc32: 0,
        },
      ],
    });

    expectError(() => validateDocxZip(bytes), "malformed_docx");
  });

  it("rejects an archive with no central directory", () => {
    expectError(() => validateDocxZip(new Uint8Array([0x50, 0x4b, 0x03, 0x04])), "malformed_docx");
  });

  it("accepts required relationship parts without treating them as required", () => {
    const bytes = buildZip([
      { name: "[Content_Types].xml", data: CONTENT_TYPES_XML },
      { name: "_rels/.rels", data: DOCUMENT_RELS_XML },
      { name: "word/document.xml", data: createDocumentXml(["Hello."]) },
    ]);

    expect(validateDocxZip(bytes).entryCount).toBe(3);
  });
});
