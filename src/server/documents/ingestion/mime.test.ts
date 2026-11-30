import { describe, expect, it } from "vitest";

import {
  detectDocumentMimeType,
  documentMimeFromFileName,
  isSupportedDocumentMimeType,
  normalizeMimeType,
  parserFormatForMimeType,
  sha256Hex,
  validateUploadedBytes,
} from "@/server/documents/ingestion/mime";
import { MAX_FILE_BYTES } from "@/server/documents/parsers";

const encoder = new TextEncoder();
const PDF_BYTES = encoder.encode("%PDF-1.7\n");
const DOCX_BYTES = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
const TXT_BYTES = encoder.encode("hello");

describe("MIME normalization", () => {
  it("normalizes parameters, casing, and surrounding whitespace", () => {
    expect(normalizeMimeType(" Text/Plain ; charset=UTF-8")).toBe("text/plain");
    expect(normalizeMimeType(null)).toBe("");
    expect(normalizeMimeType(undefined)).toBe("");
  });

  it("maps supported extensions case-insensitively", () => {
    expect(documentMimeFromFileName("notes.PDF")).toBe("application/pdf");
    expect(documentMimeFromFileName("report.docx")).toBe(
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    );
    expect(documentMimeFromFileName("readme.txt")).toBe("text/plain");
    expect(documentMimeFromFileName("readme")).toBeNull();
    expect(documentMimeFromFileName("readme.")).toBeNull();
    expect(documentMimeFromFileName("archive.zip")).toBeNull();
  });

  it("maps MIME types to parser formats", () => {
    expect(parserFormatForMimeType("application/pdf")).toBe("pdf");
    expect(
      parserFormatForMimeType(
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document; charset=binary",
      ),
    ).toBe("docx");
    expect(parserFormatForMimeType("text/plain")).toBe("txt");
    expect(parserFormatForMimeType("text/html")).toBe("html");
    expect(parserFormatForMimeType("application/xhtml+xml")).toBe("html");
    expect(parserFormatForMimeType("application/json")).toBeNull();
  });

  it("recognizes only the supported document types", () => {
    expect(isSupportedDocumentMimeType("application/pdf")).toBe(true);
    expect(isSupportedDocumentMimeType("text/plain")).toBe(true);
    expect(isSupportedDocumentMimeType("text/html")).toBe(false);
  });
});

describe("file signature detection", () => {
  it("detects PDF, DOCX, and strict UTF-8 text", () => {
    expect(detectDocumentMimeType(PDF_BYTES)).toBe("application/pdf");
    expect(detectDocumentMimeType(DOCX_BYTES)).toBe(
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    );
    expect(detectDocumentMimeType(TXT_BYTES)).toBe("text/plain");
  });

  it("accepts the empty and spanned ZIP signatures as DOCX candidates", () => {
    expect(detectDocumentMimeType(new Uint8Array([0x50, 0x4b, 0x05, 0x06]))).toBe(
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    );
    expect(detectDocumentMimeType(new Uint8Array([0x50, 0x4b, 0x07, 0x08]))).toBe(
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    );
  });

  it("rejects invalid UTF-8 bytes that are not a known signature", () => {
    expect(detectDocumentMimeType(new Uint8Array([0xff, 0xfe, 0xfd]))).toBeNull();
  });

  it("hashes bytes with SHA-256", () => {
    expect(sha256Hex(TXT_BYTES)).toBe(
      "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
    );
  });
});

describe("uploaded byte validation", () => {
  it("accepts bytes that match the reservation", () => {
    expect(
      validateUploadedBytes({
        bytes: TXT_BYTES,
        expectedByteSize: TXT_BYTES.byteLength,
        expectedSha256: sha256Hex(TXT_BYTES),
        expectedMimeType: "text/plain; charset=utf-8",
      }),
    ).toEqual({
      byteSize: TXT_BYTES.byteLength,
      sha256: sha256Hex(TXT_BYTES),
      mimeType: "text/plain",
    });
  });

  it("accepts an uppercase reserved checksum", () => {
    expect(
      validateUploadedBytes({
        bytes: PDF_BYTES,
        expectedByteSize: PDF_BYTES.byteLength,
        expectedSha256: sha256Hex(PDF_BYTES).toUpperCase(),
        expectedMimeType: "application/pdf",
      }).mimeType,
    ).toBe("application/pdf");
  });

  it("rejects a size mismatch", () => {
    expect(() =>
      validateUploadedBytes({
        bytes: TXT_BYTES,
        expectedByteSize: TXT_BYTES.byteLength + 1,
        expectedSha256: sha256Hex(TXT_BYTES),
        expectedMimeType: "text/plain",
      }),
    ).toThrowError(expect.objectContaining({ code: "file_signature_mismatch" }));
  });

  it("rejects a checksum mismatch", () => {
    expect(() =>
      validateUploadedBytes({
        bytes: TXT_BYTES,
        expectedByteSize: TXT_BYTES.byteLength,
        expectedSha256: sha256Hex(encoder.encode("other")),
        expectedMimeType: "text/plain",
      }),
    ).toThrowError(expect.objectContaining({ code: "file_signature_mismatch" }));
  });

  it("rejects a declared type that does not match the bytes", () => {
    expect(() =>
      validateUploadedBytes({
        bytes: TXT_BYTES,
        expectedByteSize: TXT_BYTES.byteLength,
        expectedSha256: sha256Hex(TXT_BYTES),
        expectedMimeType: "application/pdf",
      }),
    ).toThrowError(expect.objectContaining({ code: "file_signature_mismatch" }));
  });

  it("rejects an unsupported reserved type", () => {
    expect(() =>
      validateUploadedBytes({
        bytes: TXT_BYTES,
        expectedByteSize: TXT_BYTES.byteLength,
        expectedSha256: sha256Hex(TXT_BYTES),
        expectedMimeType: "text/html",
      }),
    ).toThrowError(expect.objectContaining({ code: "file_signature_mismatch" }));
  });

  it("rejects empty and oversized byte arrays before hashing", () => {
    expect(() =>
      validateUploadedBytes({
        bytes: new Uint8Array(),
        expectedByteSize: 0,
        expectedSha256: "",
        expectedMimeType: "text/plain",
      }),
    ).toThrowError(expect.objectContaining({ code: "invalid_byte_size" }));

    expect(() =>
      validateUploadedBytes({
        bytes: new Uint8Array(MAX_FILE_BYTES + 1),
        expectedByteSize: MAX_FILE_BYTES + 1,
        expectedSha256: "",
        expectedMimeType: "text/plain",
      }),
    ).toThrowError(expect.objectContaining({ code: "invalid_byte_size" }));
  });
});
