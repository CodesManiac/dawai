import { describe, expect, it, vi } from "vitest";

import {
  createIngestionStorageAdapter,
  SOURCE_DOWNLOAD_URL_TTL_SECONDS,
} from "@/server/documents/ingestion/storage-adapter";
import { MAX_FILE_BYTES } from "@/server/documents/parsers";
import {
  INGESTION_STORAGE_BUCKET,
  IngestionStorageTransportError,
  type IngestionStorageTransport,
} from "@/server/supabase/service-role";

const PATH = "user/source/attempt/original";
const UPLOAD = {
  signedUrl: "https://storage.example/upload",
  token: "signed-token",
  path: PATH,
};

function createTransport(overrides: Partial<IngestionStorageTransport> = {}) {
  const transport: IngestionStorageTransport = {
    createSignedUploadUrl: vi.fn(async () => UPLOAD),
    createSignedDownloadUrl: vi.fn(async () => ({ signedUrl: "https://storage.example/download" })),
    downloadObject: vi.fn(async () => ({
      bytes: new TextEncoder().encode("hello"),
      contentType: "text/plain",
      size: 5,
    })),
    deleteObject: vi.fn(async () => "deleted" as const),
    ...overrides,
  };

  return transport;
}

describe("ingestion Storage adapter", () => {
  it("creates a signed upload URL for a validated object path", async () => {
    const transport = createTransport();
    const adapter = createIngestionStorageAdapter(transport);

    await expect(adapter.createSignedUploadUrl(PATH)).resolves.toEqual(UPLOAD);
    expect(transport.createSignedUploadUrl).toHaveBeenCalledWith(PATH);
  });

  it("uses a 60-second signed download URL", async () => {
    const transport = createTransport();
    const adapter = createIngestionStorageAdapter(transport);

    await expect(adapter.createSignedDownloadUrl(PATH)).resolves.toEqual({
      signedUrl: "https://storage.example/download",
    });
    expect(SOURCE_DOWNLOAD_URL_TTL_SECONDS).toBe(60);
    expect(transport.createSignedDownloadUrl).toHaveBeenCalledWith(PATH, 60);
  });

  it("passes the abort signal through when downloading", async () => {
    const transport = createTransport();
    const adapter = createIngestionStorageAdapter(transport);
    const controller = new AbortController();

    await expect(adapter.downloadObject(PATH, controller.signal)).resolves.toMatchObject({
      size: 5,
      contentType: "text/plain",
    });
    expect(transport.downloadObject).toHaveBeenCalledWith(PATH, controller.signal);
  });

  it.each([
    ["empty", { bytes: new Uint8Array(), contentType: null, size: 0 }],
    [
      "larger than the approved size",
      { bytes: new Uint8Array(1), contentType: null, size: MAX_FILE_BYTES + 1 },
    ],
    [
      "whose bytes exceed the approved size",
      {
        bytes: { byteLength: MAX_FILE_BYTES + 1 } as Uint8Array,
        contentType: null,
        size: 1,
      },
    ],
  ])("rejects a downloaded object that is %s", async (_label, object) => {
    const transport = createTransport({
      downloadObject: vi.fn(async () => object),
    });
    const adapter = createIngestionStorageAdapter(transport);

    await expect(adapter.downloadObject(PATH)).rejects.toMatchObject({
      code: "invalid_byte_size",
    });
  });

  it("deletes only from the ingestion bucket", async () => {
    const transport = createTransport();
    const adapter = createIngestionStorageAdapter(transport);

    await expect(adapter.deleteObject(INGESTION_STORAGE_BUCKET, PATH)).resolves.toBe("deleted");
    expect(transport.deleteObject).toHaveBeenCalledWith(PATH);

    await expect(adapter.deleteObject("public-avatars", PATH)).rejects.toMatchObject({
      code: "storage_invalid_path",
    });
    expect(transport.deleteObject).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["", "empty"],
    ["/absolute/path", "absolute"],
    ["user/../other", "dot segment"],
    ["user/./other", "current segment"],
    ["user//other", "empty segment"],
    ["user\\other", "backslash"],
    [`${"a".repeat(1025)}`, "too long"],
  ])("rejects an invalid object path (%s)", async (path) => {
    const transport = createTransport();
    const adapter = createIngestionStorageAdapter(transport);

    await expect(adapter.createSignedUploadUrl(path)).rejects.toMatchObject({
      code: "storage_invalid_path",
    });
    await expect(adapter.createSignedDownloadUrl(path)).rejects.toMatchObject({
      code: "storage_invalid_path",
    });
    await expect(adapter.downloadObject(path)).rejects.toMatchObject({
      code: "storage_invalid_path",
    });
    await expect(adapter.deleteObject(INGESTION_STORAGE_BUCKET, path)).rejects.toMatchObject({
      code: "storage_invalid_path",
    });
    expect(transport.createSignedUploadUrl).not.toHaveBeenCalled();
  });

  it.each([
    ["not_found", "storage_not_found"],
    ["unavailable", "storage_unavailable"],
    ["unknown", "storage_unavailable"],
  ] as const)("maps a Storage transport %s error", async (code, expected) => {
    const transport = createTransport({
      createSignedUploadUrl: vi.fn(async () => {
        throw new IngestionStorageTransportError(code);
      }),
    });
    const adapter = createIngestionStorageAdapter(transport);

    await expect(adapter.createSignedUploadUrl(PATH)).rejects.toMatchObject({ code: expected });
  });
});
