import { randomUUID } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { PENDING_CLEANUP_STATES } from "@/server/db/cleanup";
import type { LearningRepositories } from "@/server/db/contracts";
import type { CreateSourceInput } from "@/server/db/schemas";
import type { Source, SourceIngestionAttempt, StorageCleanupEntry } from "@/server/db/types";
import { IngestionOperationError } from "@/server/documents/ingestion/errors";
import { sha256Hex } from "@/server/documents/ingestion/mime";
import {
  IngestionRpcError,
  type IngestionRpcAdapter,
} from "@/server/documents/ingestion/rpc-adapter";
import {
  BEST_EFFORT_CLEANUP_BUDGET_MS,
  BEST_EFFORT_CLEANUP_LIMIT,
  createIngestionService,
  EXPLICIT_CLEANUP_BUDGET_MS,
  UPLOAD_TOKEN_TTL_MS,
} from "@/server/documents/ingestion/service";
import type { IngestionStorageAdapter } from "@/server/documents/ingestion/storage-adapter";
import type { fetchPublicHtml } from "@/server/documents/ingestion/public-html";
import { MAX_EXTRACTED_CHARACTERS } from "@/server/documents/parsers";
import {
  INGESTION_STORAGE_BUCKET,
  IngestionStorageTransportError,
} from "@/server/supabase/service-role";

const ACTOR_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ACTOR_ID = "99999999-9999-4999-8999-999999999999";
const PACK_ID = "22222222-2222-4222-8222-222222222222";
const SOURCE_ID = "33333333-3333-4333-8333-333333333333";
const OTHER_SOURCE_ID = "44444444-4444-4444-8444-444444444444";
const ATTEMPT_ID = "55555555-5555-4555-8555-555555555555";
const LEDGER_ID = "66666666-6666-4666-8666-666666666666";
const NOW = Date.parse("2026-11-09T12:00:00.000Z");
const NOW_ISO = new Date(NOW).toISOString();
const STORAGE_PATH = `${ACTOR_ID}/${SOURCE_ID}/${ATTEMPT_ID}/original`;
const encoder = new TextEncoder();

function createSource(overrides: Partial<Source> = {}): Source {
  return {
    id: SOURCE_ID,
    userId: ACTOR_ID,
    studyPackId: PACK_ID,
    type: "text",
    title: "Source",
    metadata: {},
    status: "pending",
    failureMessage: null,
    storagePath: null,
    sourceUrl: null,
    textContent: null,
    extractedText: null,
    wordCount: null,
    contentHash: null,
    contentVersion: 0,
    mimeType: null,
    byteSize: null,
    pageCount: null,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    ...overrides,
  };
}

function createAttempt(overrides: Partial<SourceIngestionAttempt> = {}): SourceIngestionAttempt {
  return {
    id: ATTEMPT_ID,
    userId: ACTOR_ID,
    sourceId: SOURCE_ID,
    kind: "create",
    status: "reserved",
    storagePath: null,
    mimeType: null,
    byteSize: null,
    fileSha256: null,
    wordCount: null,
    pageCount: null,
    requiresUpload: false,
    uploadExpiresAt: null,
    uploadedAt: null,
    processingStartedAt: null,
    processingDeadline: null,
    failureCode: null,
    failureMessage: null,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    ...overrides,
  };
}

function createCleanup(overrides: Partial<StorageCleanupEntry> = {}): StorageCleanupEntry {
  return {
    id: LEDGER_ID,
    userId: ACTOR_ID,
    sourceId: SOURCE_ID,
    attemptId: ATTEMPT_ID,
    bucketId: INGESTION_STORAGE_BUCKET,
    objectPath: STORAGE_PATH,
    state: "delete_pending",
    byteSize: 5,
    deleteRequestedAt: NOW_ISO,
    deleteNotBefore: NOW_ISO,
    deletedAt: null,
    deleteVerifiedAt: null,
    deleteVerification: null,
    retryCount: 0,
    lastError: null,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    ...overrides,
  };
}

type Harness = {
  sources: Map<string, Source>;
  attempts: Map<string, SourceIngestionAttempt>;
  cleanup: StorageCleanupEntry[];
  repositories: LearningRepositories;
  storage: IngestionStorageAdapter;
  rpc: IngestionRpcAdapter;
  fetchHtml: ReturnType<typeof vi.fn>;
  service: ReturnType<typeof createIngestionService>;
};

function createHarness(
  options: {
    sources?: Source[];
    attempts?: SourceIngestionAttempt[];
    cleanup?: StorageCleanupEntry[];
  } = {},
): Harness {
  const sources = new Map((options.sources ?? []).map((source) => [source.id, source]));
  const attempts = new Map((options.attempts ?? []).map((attempt) => [attempt.id, attempt]));
  const cleanup = [...(options.cleanup ?? [])];
  const claimTokens = new Map<string, string>();
  const notUsed = vi.fn(async () => {
    throw new Error("Repository method not expected in this test.");
  });

  const repositories: LearningRepositories = {
    profiles: { get: notUsed, update: notUsed },
    courses: {
      list: notUsed,
      getById: notUsed,
      create: notUsed,
      update: notUsed,
      delete: notUsed,
    },
    studyPacks: {
      list: notUsed,
      getById: notUsed,
      create: notUsed,
      update: notUsed,
      delete: notUsed,
    },
    sources: {
      listByStudyPack: vi.fn(async (studyPackId: string) =>
        [...sources.values()].filter((source) => source.studyPackId === studyPackId),
      ),
      getById: vi.fn(async (id: string) => sources.get(id) ?? null),
      create: vi.fn(async (input: CreateSourceInput) => {
        const source = createSource({
          id: randomUUID(),
          studyPackId: input.studyPackId,
          type: input.type,
          title: input.title,
          metadata: input.metadata ?? {},
          textContent: input.textContent ?? null,
          sourceUrl: input.sourceUrl ?? null,
        });
        sources.set(source.id, source);
        return source;
      }),
      update: notUsed,
      delete: vi.fn(async (id: string) => sources.delete(id)),
    },
    sourceAttempts: {
      getById: vi.fn(async (id: string) => attempts.get(id) ?? null),
      listBySourceIds: vi.fn(async (sourceIds: string[]) =>
        [...attempts.values()].filter((attempt) => sourceIds.includes(attempt.sourceId)),
      ),
    },
    storageCleanup: {
      listBySourceIds: vi.fn(async (sourceIds: string[]) =>
        cleanup.filter((entry) => entry.sourceId !== null && sourceIds.includes(entry.sourceId)),
      ),
      listOpen: vi.fn(async () =>
        cleanup.filter((entry) =>
          (PENDING_CLEANUP_STATES as readonly string[]).includes(entry.state),
        ),
      ),
    },
  };

  const storage: IngestionStorageAdapter = {
    createSignedUploadUrl: vi.fn(async (path: string) => ({
      signedUrl: `https://storage.example/upload/${path}`,
      token: "signed-token",
      path,
    })),
    createSignedDownloadUrl: vi.fn(async () => ({
      signedUrl: "https://storage.example/download",
    })),
    downloadObject: vi.fn(async () => ({
      bytes: encoder.encode("hello"),
      contentType: "text/plain",
      size: 5,
    })),
    deleteObject: vi.fn(async () => "deleted" as const),
  };

  const rpc: IngestionRpcAdapter = {
    reserveAttempt: vi.fn(async (input) => {
      const attemptId = randomUUID();
      const attempt = createAttempt({
        id: attemptId,
        sourceId: input.sourceId,
        kind: input.attemptKind,
        status: "reserved",
        requiresUpload: input.requiresUpload,
        mimeType: input.mimeType,
        byteSize: input.byteSize,
        fileSha256: input.fileSha256,
        uploadExpiresAt: input.uploadExpiresAt,
        storagePath: input.requiresUpload
          ? `${ACTOR_ID}/${input.sourceId}/${attemptId}/original`
          : null,
      });
      attempts.set(attemptId, attempt);

      return {
        attemptId,
        objectPath: attempt.storagePath,
        status: "reserved" as const,
        uploadExpiresAt: input.uploadExpiresAt,
        deleteNotBefore: input.uploadExpiresAt,
      };
    }),
    markUploadStaged: vi.fn(async ({ attemptId }) => {
      const attempt = attempts.get(attemptId);

      if (attempt) {
        attempt.status = "uploaded";
        attempt.uploadedAt = NOW_ISO;
      }

      return { ok: true as const };
    }),
    beginProcessing: vi.fn(async ({ attemptId }) => {
      const attempt = attempts.get(attemptId);

      if (!attempt) {
        throw new IngestionRpcError("attempt_not_found");
      }

      attempt.status = "processing";
      attempt.processingStartedAt = NOW_ISO;
      attempt.processingDeadline = new Date(NOW + 30_000).toISOString();

      const source = sources.get(attempt.sourceId);

      if (source && source.status !== "ready") {
        source.status = "processing";
      }

      return {
        processingToken: randomUUID(),
        processingStartedAt: NOW_ISO,
        processingDeadline: attempt.processingDeadline,
      };
    }),
    finalizeProcessing: vi.fn(async (input) => {
      const attempt = attempts.get(input.attemptId);

      if (!attempt) {
        throw new IngestionRpcError("attempt_not_found");
      }

      attempt.status = "ready";
      const source = sources.get(attempt.sourceId);

      if (source) {
        source.status = "ready";
        source.extractedText = input.extractedText;
        source.wordCount = input.wordCount;
        source.contentHash = input.contentHash;
        source.byteSize = input.byteSize;
        source.mimeType = input.mimeType;
        source.pageCount = input.pageCount;
        source.contentVersion += 1;
        source.failureMessage = null;
      }

      return { ok: true as const, contentVersion: source?.contentVersion ?? 1 };
    }),
    failProcessing: vi.fn(async ({ attemptId, failureCode, failureMessage }) => {
      const attempt = attempts.get(attemptId);

      if (attempt) {
        attempt.status = "failed";
        attempt.failureCode = failureCode;
        attempt.failureMessage = failureMessage;

        const source = sources.get(attempt.sourceId);

        // A failed replacement must not destroy the previous ready content.
        if (source && attempt.kind === "create") {
          source.status = "failed";
          source.failureMessage = failureMessage;
        }
      }

      return { ok: true as const };
    }),
    expireStaleAttempt: vi.fn(async () => ({ ok: true as const, expired: false as const })),
    expireAbandonedAttempts: vi.fn(async () => ({ expiredCount: 0, attemptIds: [] })),
    cancelAttempt: vi.fn(async ({ attemptId }) => {
      const attempt = attempts.get(attemptId);

      if (attempt) {
        attempt.status = "cancelled";
      }

      return { ok: true as const };
    }),
    claimStorageCleanup: vi.fn(async ({ limit }) =>
      cleanup
        .filter(
          (entry) => entry.state === "delete_pending" && Date.parse(entry.deleteNotBefore) <= NOW,
        )
        .slice(0, limit)
        .map((entry) => {
          const claimToken = randomUUID();
          claimTokens.set(entry.id, claimToken);

          return {
            ledgerId: entry.id,
            bucketId: entry.bucketId,
            objectPath: entry.objectPath,
            attemptId: entry.attemptId,
            sourceId: entry.sourceId,
            claimToken,
            deleteNotBefore: entry.deleteNotBefore,
          };
        }),
    ),
    completeStorageCleanup: vi.fn(async ({ ledgerId, claimToken, verified, outcome, error }) => {
      const entry = cleanup.find((candidate) => candidate.id === ledgerId);

      if (!entry || claimTokens.get(ledgerId) !== claimToken) {
        return { ok: false as const, code: "cleanup_not_claimed" as const };
      }

      if (verified && outcome) {
        entry.state = "deleted";
        entry.deleteVerification = outcome;
        entry.deletedAt = NOW_ISO;
        entry.deleteVerifiedAt = NOW_ISO;
        return { ok: true as const, state: "deleted" as const, verification: outcome };
      }

      entry.state = "delete_pending";
      entry.retryCount += 1;
      entry.lastError = error ?? null;
      return { ok: true as const, state: "delete_pending" as const };
    }),
  };

  const fetchHtml = vi.fn(
    async (_input: string | URL, _options?: { signal?: AbortSignal; timeoutMs?: number }) => ({
      bytes: encoder.encode("<html><body>Hello page</body></html>"),
      contentType: "text/html",
      charset: null,
      finalUrl: "https://example.edu/",
    }),
  );

  const service = createIngestionService({
    actorId: ACTOR_ID,
    repositories,
    rpc,
    storage,
    fetchHtml: fetchHtml as unknown as typeof fetchPublicHtml,
    now: () => NOW,
  });

  return { sources, attempts, cleanup, repositories, storage, rpc, fetchHtml, service };
}

describe("ingestion service text and webpage sources", () => {
  it("creates and processes a text source", async () => {
    const harness = createHarness();
    const result = await harness.service.startTextSource({
      studyPackId: PACK_ID,
      title: "Notes",
      text: "Hello world",
    });

    expect(result.status).toBe("ready");
    expect(harness.repositories.sources.create).toHaveBeenCalledWith(
      expect.objectContaining({
        studyPackId: PACK_ID,
        type: "text",
        title: "Notes",
        textContent: "Hello world",
        metadata: { characterCount: 11 },
      }),
    );
    expect(harness.rpc.reserveAttempt).toHaveBeenCalledWith(
      expect.objectContaining({
        attemptKind: "create",
        requiresUpload: false,
        mimeType: "text/plain",
        byteSize: null,
        fileSha256: null,
      }),
    );
    expect(harness.rpc.finalizeProcessing).toHaveBeenCalledWith(
      expect.objectContaining({
        extractedText: expect.stringContaining("Hello world"),
        wordCount: 2,
        mimeType: "text/plain",
      }),
    );
  });

  it("rejects empty text before creating a source", async () => {
    const harness = createHarness();

    await expect(
      harness.service.startTextSource({ studyPackId: PACK_ID, title: "Empty", text: "   " }),
    ).rejects.toMatchObject({ code: "invalid_input" });
    expect(harness.repositories.sources.create).not.toHaveBeenCalled();
  });

  it("rejects text over the approved character limit before creating a source", async () => {
    const harness = createHarness();

    await expect(
      harness.service.startTextSource({
        studyPackId: PACK_ID,
        title: "Too long",
        text: "a".repeat(MAX_EXTRACTED_CHARACTERS + 1),
      }),
    ).rejects.toMatchObject({ code: "invalid_input" });
    expect(harness.repositories.sources.create).not.toHaveBeenCalled();
  });

  it("fetches and processes a public webpage", async () => {
    const harness = createHarness();
    const result = await harness.service.startWebpageSource({
      studyPackId: PACK_ID,
      title: "Lesson",
      url: "https://example.edu/lesson",
    });

    expect(result.status).toBe("ready");
    expect(harness.fetchHtml).toHaveBeenCalledWith(
      "https://example.edu/lesson",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(harness.rpc.finalizeProcessing).toHaveBeenCalledWith(
      expect.objectContaining({
        extractedText: expect.stringContaining("Hello page"),
        mimeType: "text/html",
      }),
    );
  });

  it("rejects a private webpage URL before creating a source", async () => {
    const harness = createHarness();

    await expect(
      harness.service.startWebpageSource({
        studyPackId: PACK_ID,
        title: "Private",
        url: "http://127.0.0.1/",
      }),
    ).rejects.toMatchObject({ code: "fetch_private_address" });
    expect(harness.repositories.sources.create).not.toHaveBeenCalled();
    expect(harness.fetchHtml).not.toHaveBeenCalled();
  });

  it("records a webpage fetch failure on the source", async () => {
    const harness = createHarness();
    harness.fetchHtml.mockRejectedValueOnce(new IngestionOperationError("fetch_http_error"));

    await expect(
      harness.service.startWebpageSource({
        studyPackId: PACK_ID,
        title: "Broken",
        url: "https://example.edu/broken",
      }),
    ).rejects.toMatchObject({ code: "fetch_http_error" });

    expect(harness.rpc.failProcessing).toHaveBeenCalledWith(
      expect.objectContaining({ failureCode: "fetch_http_error" }),
    );
    const source = [...harness.sources.values()][0]!;
    expect(source.status).toBe("failed");
    expect(source.failureMessage).toContain("could not be fetched");
  });
});

describe("ingestion service document uploads", () => {
  const file = {
    fileName: "notes.txt",
    mimeType: "text/plain",
    byteSize: 5,
    sha256: sha256Hex(encoder.encode("hello")),
  };

  it("creates a document source and returns a signed upload preparation", async () => {
    const harness = createHarness();
    const result = await harness.service.startDocumentSource({
      studyPackId: PACK_ID,
      title: "Notes",
      file,
    });

    expect(result.signedUrl).toContain("https://storage.example/upload/");
    expect(result.uploadExpiresAt).toBe(new Date(NOW + UPLOAD_TOKEN_TTL_MS).toISOString());
    expect(harness.rpc.reserveAttempt).toHaveBeenCalledWith(
      expect.objectContaining({
        requiresUpload: true,
        mimeType: "text/plain",
        byteSize: 5,
        fileSha256: file.sha256,
      }),
    );
    expect(harness.storage.createSignedUploadUrl).toHaveBeenCalledWith(
      expect.stringContaining(`/${result.sourceId}/`),
    );
    expect(harness.rpc.beginProcessing).not.toHaveBeenCalled();
  });

  it.each([
    ["an unsupported extension", { ...file, fileName: "notes.exe", mimeType: "" }],
    ["an empty file", { ...file, byteSize: 0 }],
    ["an invalid checksum", { ...file, sha256: "not-a-sha256" }],
    ["a file over the approved size", { ...file, byteSize: 10 * 1024 * 1024 + 1 }],
  ])("rejects %s before creating a source", async (_label, invalidFile) => {
    const harness = createHarness();

    await expect(
      harness.service.startDocumentSource({
        studyPackId: PACK_ID,
        title: "Invalid",
        file: invalidFile,
      }),
    ).rejects.toMatchObject({
      code: expect.stringMatching(
        /^(unsupported_mime_type|invalid_byte_size|invalid_file_sha256)$/,
      ),
    });
    expect(harness.repositories.sources.create).not.toHaveBeenCalled();
  });

  it("cancels the attempt and removes the source when signing the upload fails", async () => {
    const harness = createHarness();
    vi.mocked(harness.storage.createSignedUploadUrl).mockRejectedValueOnce(
      new IngestionStorageTransportError("unavailable"),
    );

    await expect(
      harness.service.startDocumentSource({ studyPackId: PACK_ID, title: "Notes", file }),
    ).rejects.toMatchObject({ code: "storage_unavailable" });

    expect(harness.rpc.cancelAttempt).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: ACTOR_ID }),
    );
    expect(harness.sources.size).toBe(0);
  });

  it("rejects a reservation without an object path and cleans up", async () => {
    const harness = createHarness();
    vi.mocked(harness.rpc.reserveAttempt).mockResolvedValueOnce({
      attemptId: ATTEMPT_ID,
      objectPath: null,
      status: "reserved",
      uploadExpiresAt: null,
      deleteNotBefore: null,
    });

    await expect(
      harness.service.startDocumentSource({ studyPackId: PACK_ID, title: "Notes", file }),
    ).rejects.toMatchObject({ code: "invalid_response" });

    expect(harness.rpc.cancelAttempt).toHaveBeenCalled();
    expect(harness.sources.size).toBe(0);
  });

  it("completes a verified upload and processes it", async () => {
    const source = createSource({ status: "pending", type: "document" });
    const attempt = createAttempt({
      sourceId: SOURCE_ID,
      requiresUpload: true,
      storagePath: STORAGE_PATH,
      mimeType: "text/plain",
      byteSize: 5,
      fileSha256: file.sha256,
    });
    const harness = createHarness({ sources: [source], attempts: [attempt] });

    const result = await harness.service.completeDocumentUpload({
      sourceId: SOURCE_ID,
      attemptId: ATTEMPT_ID,
    });

    expect(result.status).toBe("ready");
    expect(harness.storage.downloadObject).toHaveBeenCalledWith(
      STORAGE_PATH,
      expect.any(AbortSignal),
    );
    expect(harness.rpc.markUploadStaged).toHaveBeenCalledWith({
      actorId: ACTOR_ID,
      attemptId: ATTEMPT_ID,
      actualByteSize: 5,
      actualSha256: file.sha256,
      actualMimeType: "text/plain",
    });
    expect(harness.rpc.finalizeProcessing).toHaveBeenCalledWith(
      expect.objectContaining({ extractedText: expect.stringContaining("hello") }),
    );
  });

  it("rejects tampered bytes before staging them", async () => {
    const source = createSource({ status: "pending", type: "document" });
    const attempt = createAttempt({
      sourceId: SOURCE_ID,
      requiresUpload: true,
      storagePath: STORAGE_PATH,
      mimeType: "text/plain",
      byteSize: 5,
      fileSha256: file.sha256,
    });
    const harness = createHarness({ sources: [source], attempts: [attempt] });
    vi.mocked(harness.storage.downloadObject).mockResolvedValueOnce({
      bytes: encoder.encode("tampered"),
      contentType: "text/plain",
      size: 8,
    });

    await expect(
      harness.service.completeDocumentUpload({ sourceId: SOURCE_ID, attemptId: ATTEMPT_ID }),
    ).rejects.toMatchObject({ code: "file_signature_mismatch" });

    expect(harness.rpc.markUploadStaged).not.toHaveBeenCalled();
    expect(harness.rpc.cancelAttempt).toHaveBeenCalledWith({
      actorId: ACTOR_ID,
      attemptId: ATTEMPT_ID,
    });
    expect(harness.attempts.get(ATTEMPT_ID)?.status).toBe("cancelled");
  });

  it("does not cancel an attempt that belongs to a different source", async () => {
    const source = createSource({ id: SOURCE_ID });
    const otherAttempt = createAttempt({
      id: ATTEMPT_ID,
      sourceId: OTHER_SOURCE_ID,
      requiresUpload: true,
      storagePath: STORAGE_PATH,
      mimeType: "text/plain",
      byteSize: 5,
      fileSha256: file.sha256,
    });
    const harness = createHarness({ sources: [source], attempts: [otherAttempt] });

    await expect(
      harness.service.completeDocumentUpload({ sourceId: SOURCE_ID, attemptId: ATTEMPT_ID }),
    ).rejects.toMatchObject({ code: "attempt_not_found" });

    expect(harness.rpc.cancelAttempt).not.toHaveBeenCalled();
    expect(harness.attempts.get(ATTEMPT_ID)?.status).toBe("reserved");
  });

  it.each([
    ["uploaded", "attempt_in_progress"],
    ["processing", "attempt_in_progress"],
    ["cancelled", "attempt_not_reserved_upload"],
    ["ready", "attempt_not_reserved_upload"],
  ])("rejects an attempt in %s state", async (status, code) => {
    const source = createSource({ status: "pending", type: "document" });
    const attempt = createAttempt({
      sourceId: SOURCE_ID,
      status: status as SourceIngestionAttempt["status"],
      requiresUpload: true,
      storagePath: STORAGE_PATH,
      mimeType: "text/plain",
      byteSize: 5,
      fileSha256: file.sha256,
    });
    const harness = createHarness({ sources: [source], attempts: [attempt] });

    await expect(
      harness.service.completeDocumentUpload({ sourceId: SOURCE_ID, attemptId: ATTEMPT_ID }),
    ).rejects.toMatchObject({ code });
    expect(harness.storage.downloadObject).not.toHaveBeenCalled();
    expect(harness.rpc.cancelAttempt).not.toHaveBeenCalled();
  });

  it("rejects a non-upload attempt without cancelling it", async () => {
    const source = createSource({ status: "pending", type: "text" });
    const attempt = createAttempt({ sourceId: SOURCE_ID, requiresUpload: false });
    const harness = createHarness({ sources: [source], attempts: [attempt] });

    await expect(
      harness.service.completeDocumentUpload({ sourceId: SOURCE_ID, attemptId: ATTEMPT_ID }),
    ).rejects.toMatchObject({ code: "attempt_metadata_missing" });
    expect(harness.rpc.cancelAttempt).not.toHaveBeenCalled();
  });

  it("rejects an expired staging reservation and cancels the upload attempt", async () => {
    const source = createSource({ status: "pending", type: "document" });
    const attempt = createAttempt({
      sourceId: SOURCE_ID,
      requiresUpload: true,
      storagePath: STORAGE_PATH,
      mimeType: "text/plain",
      byteSize: 5,
      fileSha256: file.sha256,
    });
    const harness = createHarness({ sources: [source], attempts: [attempt] });
    vi.mocked(harness.rpc.markUploadStaged).mockResolvedValueOnce({
      ok: false,
      code: "reservation_expired",
    });

    await expect(
      harness.service.completeDocumentUpload({ sourceId: SOURCE_ID, attemptId: ATTEMPT_ID }),
    ).rejects.toMatchObject({ code: "reservation_expired" });
    expect(harness.rpc.cancelAttempt).toHaveBeenCalled();
  });

  it("does not cancel when a concurrent request already staged the upload", async () => {
    const source = createSource({ status: "pending", type: "document" });
    const attempt = createAttempt({
      sourceId: SOURCE_ID,
      requiresUpload: true,
      storagePath: STORAGE_PATH,
      mimeType: "text/plain",
      byteSize: 5,
      fileSha256: file.sha256,
    });
    const harness = createHarness({ sources: [source], attempts: [attempt] });
    vi.mocked(harness.rpc.markUploadStaged).mockRejectedValueOnce(
      new IngestionRpcError("attempt_not_reserved_upload"),
    );

    await expect(
      harness.service.completeDocumentUpload({ sourceId: SOURCE_ID, attemptId: ATTEMPT_ID }),
    ).rejects.toMatchObject({ code: "attempt_not_reserved_upload" });
    expect(harness.rpc.cancelAttempt).not.toHaveBeenCalled();
  });

  it("records extraction failures for malformed uploaded documents", async () => {
    const docx = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00, 0x00]);
    const source = createSource({ status: "pending", type: "document" });
    const attempt = createAttempt({
      sourceId: SOURCE_ID,
      requiresUpload: true,
      storagePath: STORAGE_PATH,
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      byteSize: docx.byteLength,
      fileSha256: sha256Hex(docx),
    });
    const harness = createHarness({ sources: [source], attempts: [attempt] });
    vi.mocked(harness.storage.downloadObject).mockResolvedValueOnce({
      bytes: docx,
      contentType: "application/octet-stream",
      size: docx.byteLength,
    });

    await expect(
      harness.service.completeDocumentUpload({ sourceId: SOURCE_ID, attemptId: ATTEMPT_ID }),
    ).rejects.toMatchObject({ code: "extraction_failed" });

    expect(harness.rpc.failProcessing).toHaveBeenCalledWith(
      expect.objectContaining({ failureCode: "extraction_failed" }),
    );
    expect(harness.sources.get(SOURCE_ID)?.status).toBe("failed");
  });
});

describe("ingestion service retries and downloads", () => {
  it("reprocesses a text source as a replacement", async () => {
    const source = createSource({
      status: "ready",
      type: "text",
      textContent: "Hello again",
      extractedText: "Hello",
      contentVersion: 1,
    });
    const harness = createHarness({ sources: [source] });

    const result = await harness.service.retrySource({ sourceId: SOURCE_ID });

    expect(result).toEqual({
      mode: "processed",
      result: expect.objectContaining({ status: "ready", contentVersion: 2 }),
    });
    expect(harness.rpc.reserveAttempt).toHaveBeenCalledWith(
      expect.objectContaining({ attemptKind: "replace", requiresUpload: false }),
    );
    expect(harness.sources.get(SOURCE_ID)?.extractedText).toContain("Hello again");
  });

  it("requires a file to retry a document source", async () => {
    const source = createSource({ status: "failed", type: "document" });
    const harness = createHarness({ sources: [source] });

    await expect(harness.service.retrySource({ sourceId: SOURCE_ID })).rejects.toMatchObject({
      code: "upload_required",
    });
    expect(harness.rpc.reserveAttempt).not.toHaveBeenCalled();
  });

  it("returns an upload preparation when replacing a document", async () => {
    const source = createSource({ status: "ready", type: "document", storagePath: STORAGE_PATH });
    const harness = createHarness({ sources: [source] });

    const result = await harness.service.retrySource({
      sourceId: SOURCE_ID,
      file: {
        fileName: "replacement.txt",
        mimeType: "text/plain",
        byteSize: 5,
        sha256: sha256Hex(encoder.encode("hello")),
      },
    });

    expect(result.mode).toBe("upload");
    expect(harness.rpc.reserveAttempt).toHaveBeenCalledWith(
      expect.objectContaining({ attemptKind: "replace", requiresUpload: true }),
    );
  });

  it("keeps ready content when a webpage replacement fails", async () => {
    const source = createSource({
      status: "ready",
      type: "webpage",
      sourceUrl: "https://example.edu/lesson",
      extractedText: "Old content",
      contentVersion: 1,
    });
    const harness = createHarness({ sources: [source] });
    harness.fetchHtml.mockRejectedValueOnce(new IngestionOperationError("fetch_timeout"));

    await expect(harness.service.retrySource({ sourceId: SOURCE_ID })).rejects.toMatchObject({
      code: "fetch_timeout",
    });

    expect(harness.rpc.failProcessing).toHaveBeenCalledWith(
      expect.objectContaining({ failureCode: "fetch_timeout" }),
    );
    expect(harness.sources.get(SOURCE_ID)?.status).toBe("ready");
    expect(harness.sources.get(SOURCE_ID)?.extractedText).toBe("Old content");
  });

  it("rejects a text retry with no stored locator", async () => {
    const source = createSource({ status: "failed", type: "text", textContent: null });
    const harness = createHarness({ sources: [source] });

    await expect(harness.service.retrySource({ sourceId: SOURCE_ID })).rejects.toMatchObject({
      code: "source_locator_missing",
    });
  });

  it("rejects an unsupported source type", async () => {
    const source = createSource({ status: "failed", type: "video" });
    const harness = createHarness({ sources: [source] });

    await expect(harness.service.retrySource({ sourceId: SOURCE_ID })).rejects.toMatchObject({
      code: "unsupported_source_type",
    });
  });

  it("rejects a retry for a source the user cannot see", async () => {
    const harness = createHarness();

    await expect(harness.service.retrySource({ sourceId: SOURCE_ID })).rejects.toMatchObject({
      code: "source_not_found",
    });
  });

  it("creates a 60-second download URL only for a stored source", async () => {
    const source = createSource({ status: "ready", type: "document", storagePath: STORAGE_PATH });
    const attempt = createAttempt({
      status: "ready",
      storagePath: STORAGE_PATH,
      requiresUpload: true,
    });
    const harness = createHarness({ sources: [source], attempts: [attempt] });

    await expect(harness.service.createDownloadUrl({ sourceId: SOURCE_ID })).resolves.toEqual({
      signedUrl: "https://storage.example/download",
      expiresInSeconds: 60,
    });
    expect(harness.storage.createSignedDownloadUrl).toHaveBeenCalledWith(STORAGE_PATH);
    expect(harness.repositories.sourceAttempts.getById).toHaveBeenCalledWith(ATTEMPT_ID);
  });

  it("rejects a download URL for a source without storage", async () => {
    const source = createSource({ status: "ready", type: "text", storagePath: null });
    const harness = createHarness({ sources: [source] });

    await expect(harness.service.createDownloadUrl({ sourceId: SOURCE_ID })).rejects.toMatchObject({
      code: "source_has_no_storage",
    });
    expect(harness.storage.createSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it("rejects a download URL for an unknown source", async () => {
    const harness = createHarness();

    await expect(harness.service.createDownloadUrl({ sourceId: SOURCE_ID })).rejects.toMatchObject({
      code: "source_not_found",
    });
  });

  it("rejects a cross-owner source even if the repository returns the row", async () => {
    const source = createSource({
      userId: OTHER_ACTOR_ID,
      status: "ready",
      type: "document",
      storagePath: `${OTHER_ACTOR_ID}/${SOURCE_ID}/${ATTEMPT_ID}/original`,
    });
    const harness = createHarness({ sources: [source] });

    await expect(harness.service.createDownloadUrl({ sourceId: SOURCE_ID })).rejects.toMatchObject({
      code: "source_not_found",
    });
    expect(harness.storage.createSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it("rejects a tampered Storage path", async () => {
    const tamperedPath = `${ACTOR_ID}/${SOURCE_ID}/${ATTEMPT_ID}/../other`;
    const source = createSource({
      status: "ready",
      type: "document",
      storagePath: tamperedPath,
    });
    const attempt = createAttempt({
      status: "ready",
      storagePath: tamperedPath,
      requiresUpload: true,
    });
    const harness = createHarness({ sources: [source], attempts: [attempt] });

    await expect(harness.service.createDownloadUrl({ sourceId: SOURCE_ID })).rejects.toMatchObject({
      code: "storage_invalid_path",
    });
    expect(harness.storage.createSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it("rejects a Storage path whose source id does not match", async () => {
    const mismatchedPath = `${ACTOR_ID}/${OTHER_SOURCE_ID}/${ATTEMPT_ID}/original`;
    const source = createSource({
      status: "ready",
      type: "document",
      storagePath: mismatchedPath,
    });
    const attempt = createAttempt({
      status: "ready",
      storagePath: mismatchedPath,
      requiresUpload: true,
    });
    const harness = createHarness({ sources: [source], attempts: [attempt] });

    await expect(harness.service.createDownloadUrl({ sourceId: SOURCE_ID })).rejects.toMatchObject({
      code: "storage_invalid_path",
    });
    expect(harness.storage.createSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it("rejects a Storage path whose attempt row does not match", async () => {
    const source = createSource({ status: "ready", type: "document", storagePath: STORAGE_PATH });
    const attempt = createAttempt({
      sourceId: OTHER_SOURCE_ID,
      status: "ready",
      storagePath: STORAGE_PATH,
      requiresUpload: true,
    });
    const harness = createHarness({ sources: [source], attempts: [attempt] });

    await expect(harness.service.createDownloadUrl({ sourceId: SOURCE_ID })).rejects.toMatchObject({
      code: "storage_invalid_path",
    });
    expect(harness.storage.createSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it("rejects a Storage path whose attempt is missing", async () => {
    const source = createSource({ status: "ready", type: "document", storagePath: STORAGE_PATH });
    const harness = createHarness({ sources: [source] });

    await expect(harness.service.createDownloadUrl({ sourceId: SOURCE_ID })).rejects.toMatchObject({
      code: "storage_invalid_path",
    });
    expect(harness.storage.createSignedDownloadUrl).not.toHaveBeenCalled();
  });

  it("rejects a download for a source that is not ready", async () => {
    const source = createSource({
      status: "processing",
      type: "document",
      storagePath: STORAGE_PATH,
    });
    const attempt = createAttempt({
      status: "ready",
      storagePath: STORAGE_PATH,
      requiresUpload: true,
    });
    const harness = createHarness({ sources: [source], attempts: [attempt] });

    await expect(harness.service.createDownloadUrl({ sourceId: SOURCE_ID })).rejects.toMatchObject({
      code: "invalid_source_state",
    });
    expect(harness.storage.createSignedDownloadUrl).not.toHaveBeenCalled();
  });
});

describe("ingestion service cleanup and deletion", () => {
  it("deletes a source and verifies its stored object", async () => {
    const source = createSource({ status: "ready", type: "document", storagePath: STORAGE_PATH });
    const harness = createHarness({ sources: [source], cleanup: [createCleanup()] });

    const result = await harness.service.deleteSource({ sourceId: SOURCE_ID });

    expect(result).toMatchObject({
      studyPackId: PACK_ID,
      cleanup: {
        claimed: 1,
        deleted: 1,
        missing: 0,
        failed: 0,
        pending: 0,
        deferred: 0,
        nextEligibleAt: null,
      },
    });
    expect(harness.repositories.sources.delete).toHaveBeenCalledWith(SOURCE_ID);
    expect(harness.storage.deleteObject).toHaveBeenCalledWith(
      INGESTION_STORAGE_BUCKET,
      STORAGE_PATH,
    );
    expect(harness.rpc.completeStorageCleanup).toHaveBeenCalledWith(
      expect.objectContaining({ verified: true, outcome: "deleted" }),
    );
    expect(harness.cleanup[0]?.state).toBe("deleted");
  });

  it("counts an already-missing object as cleaned up", async () => {
    const source = createSource({ status: "ready", type: "document", storagePath: STORAGE_PATH });
    const harness = createHarness({ sources: [source], cleanup: [createCleanup()] });
    vi.mocked(harness.storage.deleteObject).mockResolvedValueOnce("missing");

    const result = await harness.service.deleteSource({ sourceId: SOURCE_ID });

    expect(result.cleanup).toMatchObject({ deleted: 0, missing: 1, failed: 0, pending: 0 });
    expect(harness.rpc.completeStorageCleanup).toHaveBeenCalledWith(
      expect.objectContaining({ verified: true, outcome: "missing" }),
    );
  });

  it("records a failed Storage delete and leaves the ledger pending", async () => {
    const source = createSource({ status: "ready", type: "document", storagePath: STORAGE_PATH });
    const harness = createHarness({ sources: [source], cleanup: [createCleanup()] });
    vi.mocked(harness.storage.deleteObject).mockRejectedValueOnce(
      new IngestionStorageTransportError("unavailable"),
    );

    const result = await harness.service.deleteSource({ sourceId: SOURCE_ID });

    expect(result.cleanup).toMatchObject({ claimed: 1, deleted: 0, failed: 1, pending: 1 });
    expect(harness.rpc.completeStorageCleanup).toHaveBeenCalledWith(
      expect.objectContaining({ verified: false, error: "storage_unavailable" }),
    );
    expect(harness.cleanup[0]?.state).toBe("delete_pending");
    expect(harness.cleanup[0]?.lastError).toBe("storage_unavailable");
  });

  it("reports a claim that expired before completion as pending", async () => {
    const source = createSource({ status: "ready", type: "document", storagePath: STORAGE_PATH });
    const harness = createHarness({ sources: [source], cleanup: [createCleanup()] });
    vi.mocked(harness.rpc.completeStorageCleanup).mockResolvedValueOnce({
      ok: false,
      code: "cleanup_not_claimed",
    });

    const result = await harness.service.deleteSource({ sourceId: SOURCE_ID });

    expect(result.cleanup).toMatchObject({ claimed: 1, deleted: 0, pending: 1 });
  });

  it("keeps the source deleted when cleanup cannot start", async () => {
    const source = createSource({ status: "ready", type: "document", storagePath: STORAGE_PATH });
    const harness = createHarness({ sources: [source], cleanup: [createCleanup()] });
    vi.mocked(harness.rpc.claimStorageCleanup).mockRejectedValueOnce(
      new IngestionRpcError("rpc_unavailable"),
    );

    const result = await harness.service.deleteSource({ sourceId: SOURCE_ID });

    expect(result).toEqual({ studyPackId: PACK_ID, cleanup: null });
    expect(harness.repositories.sources.delete).toHaveBeenCalledWith(SOURCE_ID);
    expect(harness.cleanup[0]?.state).toBe("delete_pending");
  });

  it("bounds best-effort cleanup and leaves unfinished claims pending", async () => {
    vi.useFakeTimers();

    try {
      const source = createSource({ status: "ready", type: "document", storagePath: STORAGE_PATH });
      const harness = createHarness({ sources: [source], cleanup: [createCleanup()] });
      vi.mocked(harness.storage.deleteObject).mockImplementationOnce(
        () => new Promise<"deleted">(() => undefined),
      );

      const pending = harness.service.runBestEffortCleanup();
      await vi.advanceTimersByTimeAsync(BEST_EFFORT_CLEANUP_BUDGET_MS);
      const result = await pending;

      expect(result).toMatchObject({
        claimed: 1,
        deleted: 0,
        missing: 0,
        failed: 0,
        pending: 1,
      });
      expect(harness.rpc.claimStorageCleanup).toHaveBeenCalledWith({
        actorId: ACTOR_ID,
        limit: BEST_EFFORT_CLEANUP_LIMIT,
      });
      expect(harness.rpc.completeStorageCleanup).not.toHaveBeenCalled();
      expect(harness.cleanup[0]?.state).toBe("delete_pending");
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects deleting an unknown source", async () => {
    const harness = createHarness();

    await expect(harness.service.deleteSource({ sourceId: SOURCE_ID })).rejects.toMatchObject({
      code: "source_not_found",
    });
    expect(harness.repositories.sources.delete).not.toHaveBeenCalled();
  });

  it("runs cleanup with the requested limit and aggregates outcomes", async () => {
    const first = createCleanup({ id: randomUUID(), objectPath: "first" });
    const second = createCleanup({ id: randomUUID(), objectPath: "second" });
    const harness = createHarness({ cleanup: [first, second] });
    vi.mocked(harness.storage.deleteObject)
      .mockResolvedValueOnce("deleted")
      .mockRejectedValueOnce(new IngestionStorageTransportError("not_found"));

    const result = await harness.service.runStorageCleanup({ limit: 2 });

    expect(result).toEqual({
      claimed: 2,
      deleted: 1,
      missing: 0,
      failed: 1,
      pending: 1,
      deferred: 0,
      nextEligibleAt: null,
    });
    expect(harness.rpc.claimStorageCleanup).toHaveBeenCalledWith({ actorId: ACTOR_ID, limit: 2 });
    expect(harness.rpc.completeStorageCleanup).toHaveBeenCalledTimes(2);
  });

  it("returns an empty cleanup result when nothing is claimable", async () => {
    const harness = createHarness();

    await expect(harness.service.runStorageCleanup()).resolves.toEqual({
      claimed: 0,
      deleted: 0,
      missing: 0,
      failed: 0,
      pending: 0,
      deferred: 0,
      nextEligibleAt: null,
    });
    expect(harness.rpc.claimStorageCleanup).toHaveBeenCalledWith({ actorId: ACTOR_ID, limit: 10 });
  });

  it("never counts live or staged uploads as pending cleanup", async () => {
    const active = createCleanup({ id: randomUUID(), state: "active" });
    const reserved = createCleanup({ id: randomUUID(), state: "reserved" });
    const staged = createCleanup({ id: randomUUID(), state: "staged" });
    const harness = createHarness({ cleanup: [active, reserved, staged] });

    const result = await harness.service.runStorageCleanup();

    expect(result).toEqual({
      claimed: 0,
      deleted: 0,
      missing: 0,
      failed: 0,
      pending: 0,
      deferred: 0,
      nextEligibleAt: null,
    });
    expect(harness.storage.deleteObject).not.toHaveBeenCalled();
  });

  it("reports deferred cleanup separately from eligible work", async () => {
    const deferredAt = new Date(NOW + 60_000).toISOString();
    const deferred = createCleanup({ deleteNotBefore: deferredAt });
    const harness = createHarness({ cleanup: [deferred] });

    const result = await harness.service.runStorageCleanup();

    expect(result).toEqual({
      claimed: 0,
      deleted: 0,
      missing: 0,
      failed: 0,
      pending: 0,
      deferred: 1,
      nextEligibleAt: deferredAt,
    });
    expect(harness.storage.deleteObject).not.toHaveBeenCalled();
  });

  it("reports pending work outside the processed batch", async () => {
    const entries = Array.from({ length: 12 }, () => createCleanup({ id: randomUUID() }));
    const harness = createHarness({ cleanup: entries });

    const result = await harness.service.runStorageCleanup({ limit: 10 });

    expect(result).toMatchObject({
      claimed: 10,
      deleted: 10,
      failed: 0,
      pending: 2,
      deferred: 0,
    });
    expect(harness.storage.deleteObject).toHaveBeenCalledTimes(10);
  });

  it("reports both eligible and deferred work after a mixed batch", async () => {
    const eligible = createCleanup({ id: randomUUID() });
    const deferredAt = new Date(NOW + 120_000).toISOString();
    const deferred = createCleanup({ id: randomUUID(), deleteNotBefore: deferredAt });
    const harness = createHarness({ cleanup: [eligible, deferred] });

    const result = await harness.service.runStorageCleanup();

    expect(result).toEqual({
      claimed: 1,
      deleted: 1,
      missing: 0,
      failed: 0,
      pending: 0,
      deferred: 1,
      nextEligibleAt: deferredAt,
    });
  });

  it("bounds an explicit cleanup retry and leaves unfinished claims pending", async () => {
    vi.useFakeTimers();

    try {
      const harness = createHarness({ cleanup: [createCleanup()] });
      vi.mocked(harness.storage.deleteObject).mockImplementationOnce(
        () => new Promise<"deleted">(() => undefined),
      );

      const pending = harness.service.runStorageCleanup({
        limit: 1,
        budgetMs: EXPLICIT_CLEANUP_BUDGET_MS,
      });
      await vi.advanceTimersByTimeAsync(EXPLICIT_CLEANUP_BUDGET_MS);
      const result = await pending;

      expect(result).toMatchObject({ claimed: 1, failed: 0, pending: 1 });
      expect(harness.rpc.claimStorageCleanup).toHaveBeenCalledWith({ actorId: ACTOR_ID, limit: 1 });
      expect(harness.rpc.completeStorageCleanup).not.toHaveBeenCalled();
      expect(harness.cleanup[0]?.state).toBe("delete_pending");
    } finally {
      vi.useRealTimers();
    }
  });

  it("maps a cancellation RPC failure to a safe operation error", async () => {
    const harness = createHarness();
    vi.mocked(harness.rpc.cancelAttempt).mockRejectedValueOnce(
      new IngestionRpcError("permission_denied"),
    );

    await expect(harness.service.cancelAttempt({ attemptId: ATTEMPT_ID })).rejects.toMatchObject({
      code: "permission_denied",
    });
  });
});

describe("ingestion service processing deadlines", () => {
  it("fails an operation that exceeds the PostgreSQL processing deadline", async () => {
    const harness = createHarness();
    vi.mocked(harness.rpc.beginProcessing).mockResolvedValueOnce({
      processingToken: "processing-token",
      processingStartedAt: NOW_ISO,
      processingDeadline: new Date(NOW + 5).toISOString(),
    });
    harness.fetchHtml.mockImplementationOnce(
      (_input: string | URL, options?: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          options?.signal?.addEventListener("abort", () => reject(new Error("aborted")), {
            once: true,
          });
        }),
    );

    await expect(
      harness.service.startWebpageSource({
        studyPackId: PACK_ID,
        title: "Slow",
        url: "https://example.edu/slow",
      }),
    ).rejects.toMatchObject({ code: "deadline_exceeded" });

    expect(harness.rpc.failProcessing).toHaveBeenCalledWith(
      expect.objectContaining({ failureCode: "deadline_exceeded" }),
    );
  });
});
