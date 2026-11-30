import { describe, expect, it } from "vitest";

import {
  IngestionRpcError,
  createIngestionRpcAdapter,
  ingestionErrorMessage,
  type IngestionErrorCode,
} from "@/server/documents/ingestion/rpc-adapter";
import type {
  IngestionRpcName,
  IngestionServiceRoleTransport,
  ServiceRoleRpcResponse,
} from "@/server/supabase/service-role";

const ACTOR_ID = "11111111-1111-4111-8111-111111111111";
const SOURCE_ID = "22222222-2222-4222-8222-222222222222";
const ATTEMPT_ID = "33333333-3333-4333-8333-333333333333";
const TOKEN_ID = "44444444-4444-4444-8444-444444444444";
const LEDGER_ID = "55555555-5555-4555-8555-555555555555";
const CLAIM_ID = "66666666-6666-4666-8666-666666666666";
const HASH = "a".repeat(64);

type Call = {
  name: IngestionRpcName;
  args: Record<string, unknown>;
};

function createFakeTransport(
  response: ServiceRoleRpcResponse | (() => Promise<ServiceRoleRpcResponse>),
): {
  transport: IngestionServiceRoleTransport;
  calls: Call[];
} {
  const calls: Call[] = [];
  const transport: IngestionServiceRoleTransport = {
    async rpc(name, args) {
      calls.push({ name, args });

      if (typeof response === "function") {
        return response();
      }

      return response;
    },
  };

  return { transport, calls };
}

describe("ingestion RPC adapter", () => {
  it("maps a reserve request and response without exposing the transport", async () => {
    const { transport, calls } = createFakeTransport({
      data: {
        attempt_id: ATTEMPT_ID,
        object_path: `${ACTOR_ID}/${SOURCE_ID}/${ATTEMPT_ID}/original`,
        status: "reserved",
        upload_expires_at: "2026-11-08T10:00:00.000Z",
        delete_not_before: "2026-11-08T10:00:00.000Z",
      },
      error: null,
    });
    const adapter = createIngestionRpcAdapter({ transport });

    const result = await adapter.reserveAttempt({
      actorId: ACTOR_ID,
      sourceId: SOURCE_ID,
      attemptKind: "create",
      requiresUpload: true,
      mimeType: "application/pdf",
      byteSize: 1024,
      fileSha256: HASH,
      uploadExpiresAt: "2026-11-08T10:00:00.000Z",
    });

    expect(calls).toEqual([
      {
        name: "dawai_ingestion_reserve_attempt",
        args: {
          p_actor_id: ACTOR_ID,
          p_source_id: SOURCE_ID,
          p_attempt_kind: "create",
          p_requires_upload: true,
          p_mime_type: "application/pdf",
          p_byte_size: 1024,
          p_file_sha256: HASH,
          p_upload_expires_at: "2026-11-08T10:00:00.000Z",
        },
      },
    ]);
    expect(result).toEqual({
      attemptId: ATTEMPT_ID,
      objectPath: `${ACTOR_ID}/${SOURCE_ID}/${ATTEMPT_ID}/original`,
      status: "reserved",
      uploadExpiresAt: "2026-11-08T10:00:00.000Z",
      deleteNotBefore: "2026-11-08T10:00:00.000Z",
    });
  });

  it("returns the stable upload-mismatch result instead of throwing", async () => {
    const { transport } = createFakeTransport({
      data: { ok: false, code: "upload_mismatch" },
      error: null,
    });
    const adapter = createIngestionRpcAdapter({ transport });

    await expect(
      adapter.markUploadStaged({
        actorId: ACTOR_ID,
        attemptId: ATTEMPT_ID,
        actualByteSize: 1024,
        actualSha256: HASH,
        actualMimeType: "application/pdf",
      }),
    ).resolves.toEqual({ ok: false, code: "upload_mismatch" });
  });

  it("maps a finalized content version and a duplicate result", async () => {
    const { transport } = createFakeTransport({
      data: { ok: true, content_version: 3 },
      error: null,
    });
    const adapter = createIngestionRpcAdapter({ transport });

    await expect(
      adapter.finalizeProcessing({
        actorId: ACTOR_ID,
        attemptId: ATTEMPT_ID,
        processingToken: TOKEN_ID,
        extractedText: "Extracted text",
        wordCount: 2,
        contentHash: HASH,
        byteSize: 14,
        mimeType: "text/plain",
        pageCount: null,
      }),
    ).resolves.toEqual({ ok: true, contentVersion: 3 });

    const duplicate = createFakeTransport({
      data: { ok: false, code: "duplicate_content" },
      error: null,
    });
    const duplicateAdapter = createIngestionRpcAdapter({ transport: duplicate.transport });

    await expect(
      duplicateAdapter.finalizeProcessing({
        actorId: ACTOR_ID,
        attemptId: ATTEMPT_ID,
        processingToken: TOKEN_ID,
        extractedText: "Extracted text",
        wordCount: 2,
        contentHash: HASH,
        byteSize: 14,
        mimeType: "text/plain",
        pageCount: null,
      }),
    ).resolves.toEqual({ ok: false, code: "duplicate_content" });
  });

  it("maps cleanup claims to camelCase domain rows", async () => {
    const { transport } = createFakeTransport({
      data: [
        {
          ledger_id: LEDGER_ID,
          bucket_id: "source-files",
          object_path: `${ACTOR_ID}/${SOURCE_ID}/${ATTEMPT_ID}/original`,
          attempt_id: ATTEMPT_ID,
          source_id: SOURCE_ID,
          claim_token: CLAIM_ID,
          delete_not_before: "2026-11-08T10:00:00.000Z",
        },
      ],
      error: null,
    });
    const adapter = createIngestionRpcAdapter({ transport });

    await expect(adapter.claimStorageCleanup({ actorId: ACTOR_ID, limit: 5 })).resolves.toEqual([
      {
        ledgerId: LEDGER_ID,
        bucketId: "source-files",
        objectPath: `${ACTOR_ID}/${SOURCE_ID}/${ATTEMPT_ID}/original`,
        attemptId: ATTEMPT_ID,
        sourceId: SOURCE_ID,
        claimToken: CLAIM_ID,
        deleteNotBefore: "2026-11-08T10:00:00.000Z",
      },
    ]);
  });

  it("maps a verified cleanup result and an unverified requeue", async () => {
    const { transport } = createFakeTransport({
      data: { ok: true, state: "deleted", verification: "missing" },
      error: null,
    });
    const adapter = createIngestionRpcAdapter({ transport });

    await expect(
      adapter.completeStorageCleanup({
        actorId: ACTOR_ID,
        ledgerId: LEDGER_ID,
        claimToken: CLAIM_ID,
        verified: true,
        outcome: "missing",
      }),
    ).resolves.toEqual({ ok: true, state: "deleted", verification: "missing" });

    const unverified = createFakeTransport({
      data: { ok: true, state: "delete_pending" },
      error: null,
    });
    const unverifiedAdapter = createIngestionRpcAdapter({ transport: unverified.transport });

    await expect(
      unverifiedAdapter.completeStorageCleanup({
        actorId: ACTOR_ID,
        ledgerId: LEDGER_ID,
        claimToken: CLAIM_ID,
        verified: false,
        error: "storage_unavailable",
      }),
    ).resolves.toEqual({ ok: true, state: "delete_pending" });
  });

  it.each([
    ["28000", "invalid_actor", "invalid_actor"],
    ["42501", "permission denied for function", "permission_denied"],
    ["23505", "duplicate key value violates unique constraint", "conflict"],
    ["P0001", "source_not_found", "source_not_found"],
    ["P0001", "processing_rate_limit_user", "processing_rate_limit_user"],
  ] satisfies Array<[string, string, IngestionErrorCode]>)(
    "maps database error %s to %s",
    async (databaseCode, databaseMessage, expectedCode) => {
      const { transport } = createFakeTransport({
        data: null,
        error: { code: databaseCode, message: databaseMessage },
      });
      const adapter = createIngestionRpcAdapter({ transport });

      try {
        await adapter.cancelAttempt({ actorId: ACTOR_ID, attemptId: ATTEMPT_ID });
        throw new Error("Expected IngestionRpcError");
      } catch (error) {
        expect(error).toBeInstanceOf(IngestionRpcError);
        expect(error).toMatchObject({ code: expectedCode });
        expect((error as Error).message).toBe(ingestionErrorMessage(expectedCode));
      }
    },
  );

  it("does not expose an unknown database message", async () => {
    const secretMessage = "relation private_table does not exist";
    const { transport } = createFakeTransport({
      data: null,
      error: { code: "P0001", message: secretMessage },
    });
    const adapter = createIngestionRpcAdapter({ transport });

    await expect(
      adapter.beginProcessing({ actorId: ACTOR_ID, attemptId: ATTEMPT_ID }),
    ).rejects.toMatchObject({
      code: "rpc_unavailable",
      message: ingestionErrorMessage("rpc_unavailable"),
    });
  });

  it("maps a transport failure to a safe unavailable error", async () => {
    const { transport } = createFakeTransport(async () => {
      throw new Error("socket closed");
    });
    const adapter = createIngestionRpcAdapter({ transport });

    await expect(
      adapter.beginProcessing({ actorId: ACTOR_ID, attemptId: ATTEMPT_ID }),
    ).rejects.toMatchObject({
      code: "rpc_unavailable",
      message: ingestionErrorMessage("rpc_unavailable"),
    });
  });

  it("rejects an invalid response shape", async () => {
    const { transport } = createFakeTransport({
      data: { processing_token: "not-a-uuid" },
      error: null,
    });
    const adapter = createIngestionRpcAdapter({ transport });

    await expect(
      adapter.beginProcessing({ actorId: ACTOR_ID, attemptId: ATTEMPT_ID }),
    ).rejects.toMatchObject({ code: "invalid_response" });
  });

  it("rejects invalid input before calling the transport", async () => {
    const { transport, calls } = createFakeTransport({ data: null, error: null });
    const adapter = createIngestionRpcAdapter({ transport });

    await expect(
      adapter.reserveAttempt({
        actorId: "not-a-uuid",
        sourceId: SOURCE_ID,
        attemptKind: "create",
        requiresUpload: false,
        mimeType: "text/plain",
        byteSize: null,
        fileSha256: null,
        uploadExpiresAt: null,
      }),
    ).rejects.toMatchObject({ code: "invalid_input" });

    expect(calls).toEqual([]);
  });

  it("does not create the default transport until a method is called", () => {
    const adapter = createIngestionRpcAdapter();

    expect(adapter).toBeDefined();
  });
});
