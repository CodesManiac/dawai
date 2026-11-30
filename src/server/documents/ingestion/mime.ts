import "server-only";

import { createHash } from "node:crypto";

import { IngestionOperationError } from "@/server/documents/ingestion/errors";
import { MAX_FILE_BYTES } from "@/server/documents/parsers";

export const SUPPORTED_DOCUMENT_MIME_TYPES = [
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "text/plain",
] as const;

export type SupportedDocumentMimeType = (typeof SUPPORTED_DOCUMENT_MIME_TYPES)[number];

const EXTENSION_MIME_TYPES: Record<string, SupportedDocumentMimeType> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain",
};

export function normalizeMimeType(value: string | null | undefined): string {
  return (value ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
}

export function isSupportedDocumentMimeType(value: string): value is SupportedDocumentMimeType {
  return (SUPPORTED_DOCUMENT_MIME_TYPES as readonly string[]).includes(value);
}

export function documentMimeFromFileName(fileName: string): SupportedDocumentMimeType | null {
  const extension = fileName.split(".").pop()?.trim().toLowerCase();
  return extension ? (EXTENSION_MIME_TYPES[extension] ?? null) : null;
}

export function parserFormatForMimeType(mimeType: string): "pdf" | "docx" | "txt" | "html" | null {
  switch (normalizeMimeType(mimeType)) {
    case "application/pdf":
      return "pdf";
    case "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
      return "docx";
    case "text/plain":
      return "txt";
    case "text/html":
    case "application/xhtml+xml":
      return "html";
    default:
      return null;
  }
}

function startsWithAscii(bytes: Uint8Array, value: string): boolean {
  if (bytes.byteLength < value.length) {
    return false;
  }

  for (let index = 0; index < value.length; index += 1) {
    if (bytes[index] !== value.charCodeAt(index)) {
      return false;
    }
  }

  return true;
}

function isStrictUtf8(bytes: Uint8Array): boolean {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/**
 * Detect the file family from the bytes. This is intentionally narrow: it only
 * distinguishes the three supported upload formats and never trusts the
 * browser-provided MIME type or filename.
 */
export function detectDocumentMimeType(bytes: Uint8Array): SupportedDocumentMimeType | null {
  if (startsWithAscii(bytes, "%PDF-")) {
    return "application/pdf";
  }

  if (
    startsWithAscii(bytes, "PK\u0003\u0004") ||
    startsWithAscii(bytes, "PK\u0005\u0006") ||
    startsWithAscii(bytes, "PK\u0007\u0008")
  ) {
    return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  }

  if (isStrictUtf8(bytes)) {
    return "text/plain";
  }

  return null;
}

export function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export type UploadedBytesValidation = {
  byteSize: number;
  sha256: string;
  mimeType: SupportedDocumentMimeType;
};

/**
 * Revalidate the downloaded object against the reservation before it is
 * marked staged. The browser may only influence the reservation; the actual
 * bytes are downloaded and checked server-side.
 */
export function validateUploadedBytes(input: {
  bytes: Uint8Array;
  expectedByteSize: number;
  expectedSha256: string;
  expectedMimeType: string;
}): UploadedBytesValidation {
  const byteSize = input.bytes.byteLength;

  if (byteSize < 1 || byteSize > MAX_FILE_BYTES) {
    throw new IngestionOperationError("invalid_byte_size");
  }

  const sha256 = sha256Hex(input.bytes);
  const expectedMimeType = normalizeMimeType(input.expectedMimeType);
  const detectedMimeType = detectDocumentMimeType(input.bytes);

  if (
    byteSize !== input.expectedByteSize ||
    sha256 !== input.expectedSha256.toLowerCase() ||
    detectedMimeType === null ||
    detectedMimeType !== expectedMimeType ||
    !isSupportedDocumentMimeType(expectedMimeType)
  ) {
    throw new IngestionOperationError("file_signature_mismatch");
  }

  return {
    byteSize,
    sha256,
    mimeType: detectedMimeType,
  };
}
