import { webcrypto } from "node:crypto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  putFileToSignedUrl,
  sha256File,
  uploadNewDocument,
  uploadReplacementDocument,
} from "@/features/ingestion/client/document-upload";
import { MAX_UPLOAD_BYTES, type DocumentUploadPreparationView } from "@/features/ingestion/types";

const mocks = vi.hoisted(() => ({
  prepareDocumentUploadAction: vi.fn(),
  completeDocumentUploadAction: vi.fn(),
  retrySourceAction: vi.fn(),
  cancelAttemptAction: vi.fn(),
}));

vi.mock("@/features/ingestion/server/actions", () => mocks);

const SOURCE_ID = "11111111-1111-4111-8111-111111111111";
const PACK_ID = "22222222-2222-4222-8222-222222222222";
const ATTEMPT_ID = "33333333-3333-4333-8333-333333333333";
const SIGNED_URL = "https://storage.example/upload/path";
const encoder = new TextEncoder();

const PREPARATION: DocumentUploadPreparationView = {
  sourceId: SOURCE_ID,
  studyPackId: PACK_ID,
  attemptId: ATTEMPT_ID,
  signedUrl: SIGNED_URL,
  objectPath: "user/source/attempt/original",
  uploadExpiresAt: "2026-11-09T14:00:00.000Z",
};

type Handler = (event: { lengthComputable?: boolean; loaded?: number; total?: number }) => void;

class FakeXmlHttpRequest {
  static instances: FakeXmlHttpRequest[] = [];

  status = 200;
  open = vi.fn();
  setRequestHeader = vi.fn();
  send = vi.fn();
  abort = vi.fn(() => this.emit("abort"));
  upload = {
    handlers: new Map<string, Handler[]>(),
    addEventListener: (type: string, handler: Handler) => {
      const handlers = this.upload.handlers.get(type) ?? [];
      handlers.push(handler);
      this.upload.handlers.set(type, handlers);
    },
    emit: (type: string, event: Parameters<Handler>[0]) => {
      for (const handler of this.upload.handlers.get(type) ?? []) {
        handler(event);
      }
    },
  };

  private handlers = new Map<string, Array<() => void>>();

  constructor() {
    FakeXmlHttpRequest.instances.push(this);
  }

  addEventListener(type: string, handler: () => void) {
    const handlers = this.handlers.get(type) ?? [];
    handlers.push(handler);
    this.handlers.set(type, handlers);
  }

  removeEventListener(type: string, handler: () => void) {
    const handlers = this.handlers.get(type) ?? [];
    this.handlers.set(
      type,
      handlers.filter((candidate) => candidate !== handler),
    );
  }

  emit(type: string) {
    for (const handler of this.handlers.get(type) ?? []) {
      handler();
    }
  }

  emitProgress(loaded: number, total: number, lengthComputable = true) {
    this.upload.emit("progress", { lengthComputable, loaded, total });
  }

  emitLoad(status = 200) {
    this.status = status;
    this.emit("load");
  }
}

function makeFile(
  bytes: Uint8Array,
  overrides: Partial<Pick<File, "name" | "type" | "size">> = {},
): File {
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);

  return {
    name: overrides.name ?? "notes.txt",
    type: overrides.type ?? "text/plain",
    size: overrides.size ?? bytes.byteLength,
    arrayBuffer: async () => buffer,
  } as unknown as File;
}

function latestRequest(): FakeXmlHttpRequest {
  const request = FakeXmlHttpRequest.instances.at(-1);

  if (!request) {
    throw new Error("No XMLHttpRequest was created.");
  }

  return request;
}

async function waitForRequest(): Promise<FakeXmlHttpRequest> {
  await vi.waitFor(() => expect(FakeXmlHttpRequest.instances.length).toBeGreaterThan(0));
  return latestRequest();
}

function resetMocks() {
  mocks.prepareDocumentUploadAction.mockReset().mockResolvedValue({
    status: "success",
    message: "Upload prepared.",
    data: PREPARATION,
  });
  mocks.completeDocumentUploadAction.mockReset().mockResolvedValue({
    status: "success",
    message: "Source is ready.",
    data: {
      sourceId: SOURCE_ID,
      studyPackId: PACK_ID,
      attemptId: ATTEMPT_ID,
      status: "ready",
      contentVersion: 1,
    },
  });
  mocks.retrySourceAction.mockReset().mockResolvedValue({
    status: "success",
    message: "Upload prepared.",
    data: { mode: "upload", upload: PREPARATION },
  });
  mocks.cancelAttemptAction.mockReset().mockResolvedValue({
    status: "success",
    message: "Upload cancelled.",
  });
}

beforeEach(() => {
  FakeXmlHttpRequest.instances = [];
  vi.stubGlobal("XMLHttpRequest", FakeXmlHttpRequest);
  vi.stubGlobal("crypto", webcrypto);
  resetMocks();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("browser file hashing", () => {
  it("hashes file bytes with SHA-256", async () => {
    await expect(sha256File(makeFile(encoder.encode("hello")))).resolves.toBe(
      "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
    );
  });

  it("rejects an already-aborted hash without reading the file", async () => {
    const file = makeFile(encoder.encode("hello"));
    const arrayBuffer = vi.spyOn(file, "arrayBuffer");
    const controller = new AbortController();
    controller.abort();

    await expect(sha256File(file, controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(arrayBuffer).not.toHaveBeenCalled();
  });
});

describe("signed URL uploads", () => {
  it("uploads with x-upsert disabled and reports real progress", async () => {
    const file = makeFile(encoder.encode("hello"));
    const progress: number[] = [];

    const result = putFileToSignedUrl({
      url: SIGNED_URL,
      file,
      onProgress: (percent) => progress.push(percent),
    });
    const request = latestRequest();

    expect(request.open).toHaveBeenCalledWith("PUT", SIGNED_URL, true);
    expect(request.setRequestHeader).toHaveBeenCalledWith("x-upsert", "false");
    expect(request.setRequestHeader).toHaveBeenCalledWith("content-type", "text/plain");
    expect(request.send).toHaveBeenCalledWith(file);

    request.emitProgress(2, 5);
    request.emitLoad(200);

    await expect(result).resolves.toBeUndefined();
    expect(progress).toEqual([40, 100]);
  });

  it("falls back to the file size when the total is unavailable", async () => {
    const file = makeFile(encoder.encode("hello"));
    const progress: number[] = [];

    const result = putFileToSignedUrl({
      url: SIGNED_URL,
      file,
      onProgress: (percent) => progress.push(percent),
    });
    const request = latestRequest();

    request.emitProgress(3, 0, false);
    request.emitLoad(201);

    await expect(result).resolves.toBeUndefined();
    expect(progress).toEqual([60, 100]);
  });

  it("rejects a non-2xx response", async () => {
    const result = putFileToSignedUrl({
      url: SIGNED_URL,
      file: makeFile(encoder.encode("hello")),
    });

    latestRequest().emitLoad(500);

    await expect(result).rejects.toThrow("The file could not be uploaded.");
  });

  it("rejects a network error", async () => {
    const result = putFileToSignedUrl({
      url: SIGNED_URL,
      file: makeFile(encoder.encode("hello")),
    });

    latestRequest().emit("error");

    await expect(result).rejects.toThrow("The file could not be uploaded.");
  });

  it("aborts the request when the signal aborts", async () => {
    const controller = new AbortController();
    const result = putFileToSignedUrl({
      url: SIGNED_URL,
      file: makeFile(encoder.encode("hello")),
      signal: controller.signal,
    });
    const request = latestRequest();

    controller.abort();

    await expect(result).rejects.toMatchObject({ name: "AbortError" });
    expect(request.abort).toHaveBeenCalled();
  });

  it("rejects an already-aborted signal without creating a request", async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(
      putFileToSignedUrl({
        url: SIGNED_URL,
        file: makeFile(encoder.encode("hello")),
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(FakeXmlHttpRequest.instances).toHaveLength(0);
  });
});

describe("new document upload flow", () => {
  it("hashes, prepares, uploads, and verifies a new document", async () => {
    const phases: string[] = [];
    const progress: number[] = [];

    const result = uploadNewDocument({
      studyPackId: PACK_ID,
      title: "Notes",
      file: makeFile(encoder.encode("hello")),
      onPhase: (phase) => phases.push(phase),
      onProgress: (percent) => progress.push(percent),
    });
    const request = await waitForRequest();

    request.emitProgress(1, 2);
    request.emitLoad(200);

    await expect(result).resolves.toEqual({
      ok: true,
      message: "Source is ready.",
      sourceId: SOURCE_ID,
    });
    expect(phases).toEqual(["hashing", "preparing", "uploading", "verifying"]);
    expect(progress).toEqual([0, 50, 100]);
    expect(mocks.prepareDocumentUploadAction).toHaveBeenCalledWith({
      studyPackId: PACK_ID,
      title: "Notes",
      file: {
        fileName: "notes.txt",
        mimeType: "text/plain",
        byteSize: 5,
        sha256: "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
      },
    });
    expect(mocks.completeDocumentUploadAction).toHaveBeenCalledWith({
      sourceId: SOURCE_ID,
      attemptId: ATTEMPT_ID,
    });
  });

  it("returns a preparation error without uploading", async () => {
    mocks.prepareDocumentUploadAction.mockResolvedValueOnce({
      status: "error",
      message: "This study pack already has the maximum of 10 sources.",
    });

    await expect(
      uploadNewDocument({
        studyPackId: PACK_ID,
        title: "Notes",
        file: makeFile(encoder.encode("hello")),
      }),
    ).resolves.toEqual({
      ok: false,
      message: "This study pack already has the maximum of 10 sources.",
    });
    expect(FakeXmlHttpRequest.instances).toHaveLength(0);
  });

  it("cancels the attempt when verification fails", async () => {
    mocks.completeDocumentUploadAction.mockResolvedValueOnce({
      status: "error",
      message: "The uploaded file does not match its declared type or checksum.",
    });

    const result = uploadNewDocument({
      studyPackId: PACK_ID,
      title: "Notes",
      file: makeFile(encoder.encode("hello")),
    });
    (await waitForRequest()).emitLoad(200);

    await expect(result).resolves.toEqual({
      ok: false,
      message: "The uploaded file does not match its declared type or checksum.",
    });
    expect(mocks.cancelAttemptAction).toHaveBeenCalledWith({ attemptId: ATTEMPT_ID });
  });

  it("cancels the attempt when the Storage upload fails", async () => {
    const result = uploadNewDocument({
      studyPackId: PACK_ID,
      title: "Notes",
      file: makeFile(encoder.encode("hello")),
    });
    (await waitForRequest()).emitLoad(503);

    await expect(result).resolves.toEqual({
      ok: false,
      message: "The file could not be uploaded.",
    });
    expect(mocks.cancelAttemptAction).toHaveBeenCalledWith({ attemptId: ATTEMPT_ID });
  });

  it("rejects an empty file before hashing", async () => {
    await expect(
      uploadNewDocument({
        studyPackId: PACK_ID,
        title: "Notes",
        file: makeFile(new Uint8Array(), { size: 0 }),
      }),
    ).resolves.toEqual({ ok: false, message: "Choose a non-empty file." });
    expect(mocks.prepareDocumentUploadAction).not.toHaveBeenCalled();
  });

  it("rejects an oversized file before hashing", async () => {
    await expect(
      uploadNewDocument({
        studyPackId: PACK_ID,
        title: "Notes",
        file: makeFile(new Uint8Array(), { size: MAX_UPLOAD_BYTES + 1 }),
      }),
    ).resolves.toEqual({ ok: false, message: "Files may be at most 10 MiB." });
    expect(mocks.prepareDocumentUploadAction).not.toHaveBeenCalled();
  });

  it("reports cancellation during hashing", async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(
      uploadNewDocument({
        studyPackId: PACK_ID,
        title: "Notes",
        file: makeFile(encoder.encode("hello")),
        signal: controller.signal,
      }),
    ).resolves.toEqual({ ok: false, message: "Upload cancelled." });
    expect(mocks.prepareDocumentUploadAction).not.toHaveBeenCalled();
  });
});

describe("replacement document upload flow", () => {
  it("prepares and verifies a replacement upload", async () => {
    const result = uploadReplacementDocument({
      sourceId: SOURCE_ID,
      file: makeFile(encoder.encode("hello")),
    });
    (await waitForRequest()).emitLoad(200);

    await expect(result).resolves.toEqual({
      ok: true,
      message: "Source is ready.",
      sourceId: SOURCE_ID,
    });
    expect(mocks.retrySourceAction).toHaveBeenCalledWith({
      sourceId: SOURCE_ID,
      file: {
        fileName: "notes.txt",
        mimeType: "text/plain",
        byteSize: 5,
        sha256: "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
      },
    });
    expect(mocks.completeDocumentUploadAction).toHaveBeenCalledWith({
      sourceId: SOURCE_ID,
      attemptId: ATTEMPT_ID,
    });
  });

  it("rejects a retry that did not produce an upload preparation", async () => {
    mocks.retrySourceAction.mockResolvedValueOnce({
      status: "success",
      message: "Source is ready.",
      data: {
        mode: "processed",
        result: {
          sourceId: SOURCE_ID,
          studyPackId: PACK_ID,
          attemptId: ATTEMPT_ID,
          status: "ready",
          contentVersion: 2,
        },
      },
    });

    await expect(
      uploadReplacementDocument({
        sourceId: SOURCE_ID,
        file: makeFile(encoder.encode("hello")),
      }),
    ).resolves.toEqual({
      ok: false,
      message: "The replacement could not be prepared.",
    });
    expect(FakeXmlHttpRequest.instances).toHaveLength(0);
  });

  it("returns a retry error without uploading", async () => {
    mocks.retrySourceAction.mockResolvedValueOnce({
      status: "error",
      message: "This source could not be read.",
    });

    await expect(
      uploadReplacementDocument({
        sourceId: SOURCE_ID,
        file: makeFile(encoder.encode("hello")),
      }),
    ).resolves.toEqual({ ok: false, message: "This source could not be read." });
    expect(FakeXmlHttpRequest.instances).toHaveLength(0);
  });

  it("rejects an oversized replacement before hashing", async () => {
    await expect(
      uploadReplacementDocument({
        sourceId: SOURCE_ID,
        file: makeFile(new Uint8Array(), { size: MAX_UPLOAD_BYTES + 1 }),
      }),
    ).resolves.toEqual({ ok: false, message: "Files may be at most 10 MiB." });
    expect(mocks.retrySourceAction).not.toHaveBeenCalled();
  });
});
