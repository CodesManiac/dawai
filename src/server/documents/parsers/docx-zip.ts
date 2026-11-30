import { crc32, inflateRawSync } from "node:zlib";

import { decodeAscii, readUint16LE, readUint32LE } from "@/server/documents/parsers/bytes";
import { validateDocxXml } from "@/server/documents/parsers/docx-xml";
import { SourceExtractionError } from "@/server/documents/parsers/errors";
import {
  MAX_DOCX_COMPRESSION_RATIO,
  MAX_DOCX_ENTRIES,
  MAX_DOCX_ENTRY_UNCOMPRESSED_BYTES,
  MAX_DOCX_MEDIA_UNCOMPRESSED_BYTES,
  MAX_DOCX_TEXT_UNCOMPRESSED_BYTES,
} from "@/server/documents/parsers/limits";

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_DIRECTORY_SIGNATURE = 0x02014b50;
const LOCAL_FILE_SIGNATURE = 0x04034b50;
const ZIP64_SENTINEL_16 = 0xffff;
const ZIP64_SENTINEL_32 = 0xffffffff;
const EOCD_MIN_SIZE = 22;
const EOCD_MAX_COMMENT_SIZE = 0xffff;

type CentralDirectoryEntry = {
  name: string;
  flags: number;
  method: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
};

export type DocxZipSummary = {
  entryCount: number;
  textEntryCount: number;
  uncompressedTextBytes: number;
};

function malformed(message = "The DOCX archive is malformed."): never {
  throw new SourceExtractionError("malformed_docx", message);
}

function zipLimit(message: string): never {
  throw new SourceExtractionError("docx_limit_exceeded", message);
}

function findEndOfCentralDirectory(data: Uint8Array): number {
  const earliest = Math.max(0, data.length - EOCD_MIN_SIZE - EOCD_MAX_COMMENT_SIZE);

  for (let offset = data.length - EOCD_MIN_SIZE; offset >= earliest; offset -= 1) {
    if (readUint32LE(data, offset) !== EOCD_SIGNATURE) {
      continue;
    }

    const commentLength = readUint16LE(data, offset + 20);

    if (offset + EOCD_MIN_SIZE + commentLength === data.length) {
      return offset;
    }
  }

  malformed("The DOCX archive has no valid ZIP directory.");
}

function decodeEntryName(bytes: Uint8Array, flags: number): string {
  if ((flags & 0x800) === 0) {
    return decodeAscii(bytes);
  }

  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch (error) {
    throw new SourceExtractionError(
      "malformed_docx",
      "The DOCX archive has an invalid file name.",
      {
        cause: error,
      },
    );
  }
}

function assertSafeEntryName(name: string): void {
  if (
    name.length === 0 ||
    name.includes("\\") ||
    name.includes("\0") ||
    name.startsWith("/") ||
    name.split("/").some((segment) => segment === "..")
  ) {
    malformed("The DOCX archive contains an unsafe file path.");
  }
}

function isMediaEntry(name: string): boolean {
  return (
    name.startsWith("word/media/") ||
    name.startsWith("word/embeddings/") ||
    name.startsWith("docProps/thumbnail.")
  );
}

function isXmlEntry(name: string): boolean {
  return name.endsWith(".xml") || name.endsWith(".rels") || name.endsWith(".vml");
}

function parseCentralDirectory(data: Uint8Array): {
  entries: CentralDirectoryEntry[];
  centralDirectoryOffset: number;
} {
  const eocdOffset = findEndOfCentralDirectory(data);
  const diskNumber = readUint16LE(data, eocdOffset + 4);
  const centralDirectoryDisk = readUint16LE(data, eocdOffset + 6);
  const entriesOnDisk = readUint16LE(data, eocdOffset + 8);
  const totalEntries = readUint16LE(data, eocdOffset + 10);
  const centralDirectorySize = readUint32LE(data, eocdOffset + 12);
  const centralDirectoryOffset = readUint32LE(data, eocdOffset + 16);

  if (
    diskNumber !== 0 ||
    centralDirectoryDisk !== 0 ||
    entriesOnDisk !== totalEntries ||
    totalEntries === 0 ||
    totalEntries === ZIP64_SENTINEL_16 ||
    centralDirectorySize === ZIP64_SENTINEL_32 ||
    centralDirectoryOffset === ZIP64_SENTINEL_32
  ) {
    zipLimit("ZIP64, multi-disk, and empty DOCX archives are not supported.");
  }

  if (totalEntries > MAX_DOCX_ENTRIES) {
    zipLimit(`DOCX archives may contain at most ${MAX_DOCX_ENTRIES} entries.`);
  }

  if (
    centralDirectoryOffset + centralDirectorySize > eocdOffset ||
    centralDirectoryOffset + centralDirectorySize > data.length
  ) {
    malformed("The DOCX central directory is out of bounds.");
  }

  const entries: CentralDirectoryEntry[] = [];
  let offset = centralDirectoryOffset;

  for (let index = 0; index < totalEntries; index += 1) {
    if (offset + 46 > centralDirectoryOffset + centralDirectorySize) {
      malformed("The DOCX central directory is truncated.");
    }

    if (readUint32LE(data, offset) !== CENTRAL_DIRECTORY_SIGNATURE) {
      malformed("The DOCX central directory has an invalid entry.");
    }

    const flags = readUint16LE(data, offset + 8);
    const method = readUint16LE(data, offset + 10);
    const entryCrc32 = readUint32LE(data, offset + 16);
    const compressedSize = readUint32LE(data, offset + 20);
    const uncompressedSize = readUint32LE(data, offset + 24);
    const nameLength = readUint16LE(data, offset + 28);
    const extraLength = readUint16LE(data, offset + 30);
    const commentLength = readUint16LE(data, offset + 32);
    const diskStart = readUint16LE(data, offset + 34);
    const localHeaderOffset = readUint32LE(data, offset + 42);
    const entryEnd = offset + 46 + nameLength + extraLength + commentLength;

    if (entryEnd > centralDirectoryOffset + centralDirectorySize) {
      malformed("The DOCX central directory entry is truncated.");
    }

    if (
      diskStart !== 0 ||
      compressedSize === ZIP64_SENTINEL_32 ||
      uncompressedSize === ZIP64_SENTINEL_32 ||
      localHeaderOffset === ZIP64_SENTINEL_32
    ) {
      zipLimit("ZIP64 and multi-disk DOCX entries are not supported.");
    }

    if ((flags & 0x1) !== 0 || (flags & 0x40) !== 0) {
      throw new SourceExtractionError(
        "malformed_docx",
        "Encrypted DOCX archives are not supported.",
      );
    }

    if (method !== 0 && method !== 8) {
      throw new SourceExtractionError(
        "malformed_docx",
        "The DOCX archive uses an unsupported compression method.",
      );
    }

    const name = decodeEntryName(data.subarray(offset + 46, offset + 46 + nameLength), flags);
    assertSafeEntryName(name);

    entries.push({
      name,
      flags,
      method,
      crc32: entryCrc32,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });

    offset = entryEnd;
  }

  return { entries, centralDirectoryOffset };
}

function readLocalEntryData(
  data: Uint8Array,
  entry: CentralDirectoryEntry,
  centralDirectoryOffset: number,
): Uint8Array {
  const localOffset = entry.localHeaderOffset;

  if (localOffset + 30 > centralDirectoryOffset) {
    malformed("A DOCX local file header is out of bounds.");
  }

  if (readUint32LE(data, localOffset) !== LOCAL_FILE_SIGNATURE) {
    malformed("A DOCX local file header is invalid.");
  }

  const localFlags = readUint16LE(data, localOffset + 6);
  const localMethod = readUint16LE(data, localOffset + 8);
  const localNameLength = readUint16LE(data, localOffset + 26);
  const localExtraLength = readUint16LE(data, localOffset + 28);
  const dataOffset = localOffset + 30 + localNameLength + localExtraLength;

  if (localMethod !== entry.method || (localFlags & 0x1) !== 0 || (localFlags & 0x40) !== 0) {
    malformed("A DOCX local file header does not match its directory entry.");
  }

  const localName = data.subarray(localOffset + 30, localOffset + 30 + localNameLength);

  if (decodeEntryName(localName, localFlags) !== entry.name) {
    malformed("A DOCX local file name does not match its directory entry.");
  }

  if (
    dataOffset > centralDirectoryOffset ||
    dataOffset + entry.compressedSize > centralDirectoryOffset
  ) {
    malformed("A DOCX entry extends beyond the archive directory.");
  }

  return data.subarray(dataOffset, dataOffset + entry.compressedSize);
}

function inspectEntry(
  data: Uint8Array,
  entry: CentralDirectoryEntry,
  centralDirectoryOffset: number,
  remainingTextBytes: number,
): number {
  if (entry.uncompressedSize > MAX_DOCX_ENTRY_UNCOMPRESSED_BYTES) {
    zipLimit(`A DOCX entry exceeds the ${MAX_DOCX_ENTRY_UNCOMPRESSED_BYTES}-byte limit.`);
  }

  if (isMediaEntry(entry.name)) {
    if (entry.uncompressedSize > MAX_DOCX_MEDIA_UNCOMPRESSED_BYTES) {
      zipLimit("A DOCX media entry exceeds the uncompressed-size limit.");
    }

    // Raw-text extraction does not read media payloads, but the local header
    // and data range still need to be structurally valid.
    readLocalEntryData(data, entry, centralDirectoryOffset);

    return 0;
  }

  if (entry.uncompressedSize > remainingTextBytes) {
    zipLimit("The DOCX text content exceeds the total uncompressed-size limit.");
  }

  if (
    entry.compressedSize > 0 &&
    entry.uncompressedSize > 0 &&
    entry.uncompressedSize / entry.compressedSize > MAX_DOCX_COMPRESSION_RATIO
  ) {
    zipLimit("The DOCX archive has an unsafe compression ratio.");
  }

  const compressed = readLocalEntryData(data, entry, centralDirectoryOffset);
  let actual: Uint8Array;

  if (entry.method === 0) {
    if (entry.compressedSize !== entry.uncompressedSize) {
      malformed("A stored DOCX entry has inconsistent sizes.");
    }

    actual = compressed;
  } else {
    try {
      actual = inflateRawSync(compressed, {
        maxOutputLength: Math.max(
          1,
          Math.min(MAX_DOCX_ENTRY_UNCOMPRESSED_BYTES, remainingTextBytes),
        ),
      });
    } catch {
      zipLimit("A DOCX entry could not be decompressed within its size limit.");
    }
  }

  if (actual.byteLength !== entry.uncompressedSize) {
    malformed("A DOCX entry has an inconsistent uncompressed size.");
  }

  if (crc32(actual) !== entry.crc32) {
    malformed("A DOCX entry failed its integrity check.");
  }

  if (isXmlEntry(entry.name)) {
    validateDocxXml(actual, entry.name);
  }

  return actual.byteLength;
}

/**
 * Validate the DOCX ZIP container before handing bytes to Mammoth.
 *
 * Bounds are enforced before decompression, and every non-media entry is
 * actually inflated with a hard output cap. This catches lying central-directory
 * sizes, compression bombs, path traversal names, encryption, ZIP64, and
 * truncated or overlapping archive structures.
 */
export function validateDocxZip(data: Uint8Array): DocxZipSummary {
  if (data.length < EOCD_MIN_SIZE) {
    malformed("The DOCX archive is too small.");
  }

  const { entries, centralDirectoryOffset } = parseCentralDirectory(data);
  const names = new Set<string>();
  let textEntryCount = 0;
  let uncompressedTextBytes = 0;
  let hasContentTypes = false;
  let hasDocument = false;

  for (const entry of entries) {
    if (names.has(entry.name)) {
      malformed("The DOCX archive contains duplicate file names.");
    }

    names.add(entry.name);

    if (entry.name === "[Content_Types].xml") {
      hasContentTypes = true;
    }

    if (entry.name === "word/document.xml") {
      hasDocument = true;
    }

    const actualBytes = inspectEntry(
      data,
      entry,
      centralDirectoryOffset,
      MAX_DOCX_TEXT_UNCOMPRESSED_BYTES - uncompressedTextBytes,
    );

    if (actualBytes > 0) {
      textEntryCount += 1;
      uncompressedTextBytes += actualBytes;
    }
  }

  if (!hasContentTypes || !hasDocument) {
    malformed("The DOCX archive is missing required document parts.");
  }

  return {
    entryCount: entries.length,
    textEntryCount,
    uncompressedTextBytes,
  };
}
