import "server-only";

import { z } from "zod";

import {
  createIngestionServiceRoleTransport,
  type IngestionRpcName,
  type IngestionServiceRoleTransport,
  type ServiceRoleRpcError,
} from "@/server/supabase/service-role";

/**
 * Narrow server-only adapter for the protected ingestion RPCs.
 *
 * Every method validates its input, invokes exactly one allow-listed RPC, and
 * validates the response before returning a camelCase domain result. Database
 * errors are mapped to stable codes; raw Postgres messages, SQL, tokens, object
 * paths, and signed URLs are never forwarded to the caller.
 *
 * The caller must resolve the actor from the validated session server-side and
 * pass that id as `actorId`. This module does not accept a user id from the
 * browser and does not export a privileged Supabase client.
 */

export const INGESTION_ERROR_CODES = [
  "invalid_actor",
  "permission_denied",
  "conflict",
  "invalid_input",
  "invalid_response",
  "rpc_unavailable",
  "source_not_found",
  "attempt_not_found",
  "invalid_attempt_kind",
  "invalid_upload_mode",
  "ingestion_limits_missing",
  "invalid_upload_expiry",
  "processing_in_progress",
  "attempt_in_progress",
  "source_not_creatable",
  "source_not_replaceable",
  "unsupported_source_type",
  "upload_not_allowed",
  "upload_required",
  "source_locator_missing",
  "invalid_mime_type",
  "unsupported_mime_type",
  "invalid_byte_size",
  "invalid_file_sha256",
  "upload_reservation_limit_reached",
  "staged_storage_limit_reached",
  "attempt_not_reserved_upload",
  "reservation_expired",
  "upload_mismatch",
  "cleanup_ledger_missing",
  "attempt_not_uploaded",
  "upload_not_staged",
  "invalid_source_state",
  "processing_rate_limit_user",
  "processing_rate_limit_source",
  "invalid_processing_token",
  "attempt_not_cancellable",
  "invalid_cleanup_claim",
  "invalid_cleanup_verification",
  "invalid_cleanup_outcome",
  "cleanup_not_claimed",
  "processing_timeout",
  "invalid_result",
  "duplicate_content",
  "source_constraint",
] as const;

export type IngestionErrorCode = (typeof INGESTION_ERROR_CODES)[number];

const DATABASE_ERROR_CODES = new Set<string>(INGESTION_ERROR_CODES);

const ERROR_MESSAGES: Record<IngestionErrorCode, string> = {
  invalid_actor: "Your session could not be verified. Sign in again.",
  permission_denied: "The ingestion service is not permitted to perform this action.",
  conflict: "The ingestion state changed. Refresh and try again.",
  invalid_input: "The ingestion request was invalid.",
  invalid_response: "The ingestion service returned an unexpected response.",
  rpc_unavailable: "The ingestion service is unavailable. Try again.",
  source_not_found: "That source was not found.",
  attempt_not_found: "That ingestion attempt was not found.",
  invalid_attempt_kind: "The ingestion attempt type was invalid.",
  invalid_upload_mode: "The ingestion upload mode was invalid.",
  ingestion_limits_missing: "The ingestion service is not configured correctly.",
  invalid_upload_expiry: "The upload reservation expired or was invalid.",
  processing_in_progress: "This source is already being processed.",
  attempt_in_progress: "This source already has an unfinished upload.",
  source_not_creatable: "This source cannot be ingested in its current state.",
  source_not_replaceable: "Only a ready source can be replaced.",
  unsupported_source_type: "This source type is not supported yet.",
  upload_not_allowed: "This source does not accept a file upload.",
  upload_required: "This source requires a file upload.",
  source_locator_missing: "The source is missing its URL or pasted text.",
  invalid_mime_type: "The file type is invalid.",
  unsupported_mime_type: "This file type is not supported.",
  invalid_byte_size: "The file size is invalid.",
  invalid_file_sha256: "The file checksum is invalid.",
  upload_reservation_limit_reached:
    "You have too many uploads in progress. Finish or cancel one and try again.",
  staged_storage_limit_reached:
    "You have too much staged upload data. Finish or cancel an upload and try again.",
  attempt_not_reserved_upload: "This attempt is not waiting for an upload.",
  reservation_expired: "The upload reservation expired. Start the upload again.",
  upload_mismatch: "The uploaded file did not match the reservation.",
  cleanup_ledger_missing: "The Storage cleanup record is missing.",
  attempt_not_uploaded: "The file upload has not finished yet.",
  upload_not_staged: "The uploaded file has not been verified yet.",
  invalid_source_state: "This source cannot start processing in its current state.",
  processing_rate_limit_user:
    "You have started too many processing jobs recently. Try again later.",
  processing_rate_limit_source:
    "This source has been processed too many times recently. Try again later.",
  invalid_processing_token: "This processing attempt is no longer active.",
  attempt_not_cancellable: "This attempt can no longer be cancelled.",
  invalid_cleanup_claim: "The Storage cleanup claim was invalid.",
  invalid_cleanup_verification: "The Storage cleanup verification was invalid.",
  invalid_cleanup_outcome: "The Storage cleanup outcome was invalid.",
  cleanup_not_claimed: "The Storage cleanup claim is no longer active.",
  processing_timeout: "Processing exceeded its deadline. Try again.",
  invalid_result: "The extracted result was invalid.",
  duplicate_content: "This content already exists in the study pack.",
  source_constraint: "The source could not be committed with the extracted content.",
};

export class IngestionRpcError extends Error {
  readonly code: IngestionErrorCode;

  constructor(code: IngestionErrorCode) {
    super(ERROR_MESSAGES[code]);
    this.name = "IngestionRpcError";
    this.code = code;
  }
}

export function ingestionErrorMessage(code: IngestionErrorCode): string {
  return ERROR_MESSAGES[code];
}

function mapServiceRoleError(error: ServiceRoleRpcError): IngestionRpcError {
  if (error.code === "28000") {
    return new IngestionRpcError("invalid_actor");
  }

  if (error.code === "42501") {
    return new IngestionRpcError("permission_denied");
  }

  if (error.code === "23505") {
    return new IngestionRpcError("conflict");
  }

  if (error.code === "P0001" && error.message && DATABASE_ERROR_CODES.has(error.message)) {
    return new IngestionRpcError(error.message as IngestionErrorCode);
  }

  // Unknown database failures are deliberately collapsed so raw Postgres
  // messages cannot leak to the caller.
  return new IngestionRpcError("rpc_unavailable");
}

const uuidSchema = z.uuid();
const timestampSchema = z.string().min(1);
const sha256Schema = z.string().regex(/^[0-9a-f]{64}$/);
const mimeTypeSchema = z.string().trim().min(1).max(255);
const byteSizeSchema = z.number().int().positive().max(10_485_760);
const limitSchema = z.number().int().min(1).max(50).optional();

const reserveAttemptInputSchema = z.object({
  actorId: uuidSchema,
  sourceId: uuidSchema,
  attemptKind: z.enum(["create", "replace"]),
  requiresUpload: z.boolean(),
  mimeType: mimeTypeSchema,
  byteSize: byteSizeSchema.nullable(),
  fileSha256: sha256Schema.nullable(),
  uploadExpiresAt: timestampSchema.nullable(),
});

const markUploadStagedInputSchema = z.object({
  actorId: uuidSchema,
  attemptId: uuidSchema,
  actualByteSize: byteSizeSchema,
  actualSha256: sha256Schema,
  actualMimeType: mimeTypeSchema,
});

const beginProcessingInputSchema = z.object({
  actorId: uuidSchema,
  attemptId: uuidSchema,
});

const finalizeProcessingInputSchema = z.object({
  actorId: uuidSchema,
  attemptId: uuidSchema,
  processingToken: uuidSchema,
  extractedText: z.string().min(1).max(100_000),
  wordCount: z.number().int().nonnegative(),
  contentHash: sha256Schema,
  byteSize: byteSizeSchema,
  mimeType: mimeTypeSchema,
  pageCount: z.number().int().positive().max(500).nullable(),
});

const failProcessingInputSchema = z.object({
  actorId: uuidSchema,
  attemptId: uuidSchema,
  processingToken: uuidSchema,
  failureCode: z.string().trim().min(1).max(64),
  failureMessage: z.string().trim().min(1).max(2000),
});

const expireStaleAttemptInputSchema = z.object({
  actorId: uuidSchema,
  sourceId: uuidSchema,
});

const expireAbandonedAttemptsInputSchema = z.object({
  actorId: uuidSchema,
  limit: limitSchema,
});

const cancelAttemptInputSchema = z.object({
  actorId: uuidSchema,
  attemptId: uuidSchema,
});

const claimStorageCleanupInputSchema = z.object({
  actorId: uuidSchema,
  limit: limitSchema,
});

const completeStorageCleanupInputSchema = z.object({
  actorId: uuidSchema,
  ledgerId: uuidSchema,
  claimToken: uuidSchema,
  verified: z.boolean(),
  outcome: z.enum(["deleted", "missing"]).nullable().optional(),
  error: z.string().trim().max(2000).nullable().optional(),
});

const reserveAttemptResponseSchema = z.object({
  attempt_id: uuidSchema,
  object_path: z.string().nullable(),
  status: z.enum(["reserved", "uploaded"]),
  upload_expires_at: timestampSchema.nullable(),
  delete_not_before: timestampSchema.nullable(),
});

const markUploadStagedResponseSchema = z.union([
  z.object({ ok: z.literal(true) }),
  z.object({
    ok: z.literal(false),
    code: z.enum(["reservation_expired", "upload_mismatch"]),
  }),
]);

const beginProcessingResponseSchema = z.object({
  processing_token: uuidSchema,
  processing_started_at: timestampSchema,
  processing_deadline: timestampSchema,
});

const finalizeProcessingResponseSchema = z.union([
  z.object({
    ok: z.literal(true),
    content_version: z.number().int().nonnegative(),
  }),
  z.object({
    ok: z.literal(false),
    code: z.enum([
      "processing_timeout",
      "invalid_result",
      "duplicate_content",
      "source_constraint",
      "cleanup_ledger_missing",
    ]),
  }),
]);

const failProcessingResponseSchema = z.object({ ok: z.literal(true) });

const expireStaleAttemptResponseSchema = z.union([
  z.object({
    ok: z.literal(true),
    expired: z.literal(true),
    code: z.enum(["processing_stale", "reservation_expired"]),
  }),
  z.object({ ok: z.literal(true), expired: z.literal(false) }),
  z.object({ ok: z.literal(false), code: z.literal("attempt_in_progress") }),
]);

const expireAbandonedAttemptsResponseSchema = z.object({
  ok: z.literal(true),
  expired_count: z.number().int().nonnegative(),
  attempt_ids: z.array(uuidSchema),
});

const cancelAttemptResponseSchema = z.object({ ok: z.literal(true) });

const claimStorageCleanupResponseSchema = z.array(
  z.object({
    ledger_id: uuidSchema,
    bucket_id: z.string().min(1),
    object_path: z.string().min(1),
    attempt_id: uuidSchema.nullable(),
    source_id: uuidSchema.nullable(),
    claim_token: uuidSchema,
    delete_not_before: timestampSchema,
  }),
);

const completeStorageCleanupResponseSchema = z.union([
  z.object({
    ok: z.literal(true),
    state: z.literal("deleted"),
    verification: z.enum(["deleted", "missing"]),
  }),
  z.object({ ok: z.literal(true), state: z.literal("delete_pending") }),
  z.object({ ok: z.literal(false), code: z.literal("cleanup_not_claimed") }),
]);

type Parser<T> = {
  safeParse: (value: unknown) => { success: true; data: T } | { success: false; error: unknown };
};

function parseInput<T>(schema: Parser<T>, value: unknown): T {
  const parsed = schema.safeParse(value);

  if (!parsed.success) {
    throw new IngestionRpcError("invalid_input");
  }

  return parsed.data;
}

export type ReserveAttemptInput = z.input<typeof reserveAttemptInputSchema>;
export type ReserveAttemptResult = {
  attemptId: string;
  objectPath: string | null;
  status: "reserved" | "uploaded";
  uploadExpiresAt: string | null;
  deleteNotBefore: string | null;
};

export type MarkUploadStagedInput = z.input<typeof markUploadStagedInputSchema>;
export type MarkUploadStagedResult =
  { ok: true } | { ok: false; code: "reservation_expired" | "upload_mismatch" };

export type BeginProcessingInput = z.input<typeof beginProcessingInputSchema>;
export type BeginProcessingResult = {
  processingToken: string;
  processingStartedAt: string;
  processingDeadline: string;
};

export type FinalizeProcessingInput = z.input<typeof finalizeProcessingInputSchema>;
export type FinalizeProcessingResult =
  | { ok: true; contentVersion: number }
  | {
      ok: false;
      code:
        | "processing_timeout"
        | "invalid_result"
        | "duplicate_content"
        | "source_constraint"
        | "cleanup_ledger_missing";
    };

export type FailProcessingInput = z.input<typeof failProcessingInputSchema>;
export type ExpireStaleAttemptInput = z.input<typeof expireStaleAttemptInputSchema>;
export type ExpireStaleAttemptResult =
  | { ok: true; expired: true; code: "processing_stale" | "reservation_expired" }
  | { ok: true; expired: false }
  | { ok: false; code: "attempt_in_progress" };

export type ExpireAbandonedAttemptsInput = z.input<typeof expireAbandonedAttemptsInputSchema>;
export type ExpireAbandonedAttemptsResult = {
  expiredCount: number;
  attemptIds: string[];
};

export type CancelAttemptInput = z.input<typeof cancelAttemptInputSchema>;
export type ClaimStorageCleanupInput = z.input<typeof claimStorageCleanupInputSchema>;
export type StorageCleanupClaim = {
  ledgerId: string;
  bucketId: string;
  objectPath: string;
  attemptId: string | null;
  sourceId: string | null;
  claimToken: string;
  deleteNotBefore: string;
};

export type CompleteStorageCleanupInput = z.input<typeof completeStorageCleanupInputSchema>;
export type CompleteStorageCleanupResult =
  | { ok: true; state: "deleted"; verification: "deleted" | "missing" }
  | { ok: true; state: "delete_pending" }
  | { ok: false; code: "cleanup_not_claimed" };

export interface IngestionRpcAdapter {
  reserveAttempt(input: ReserveAttemptInput): Promise<ReserveAttemptResult>;
  markUploadStaged(input: MarkUploadStagedInput): Promise<MarkUploadStagedResult>;
  beginProcessing(input: BeginProcessingInput): Promise<BeginProcessingResult>;
  finalizeProcessing(input: FinalizeProcessingInput): Promise<FinalizeProcessingResult>;
  failProcessing(input: FailProcessingInput): Promise<{ ok: true }>;
  expireStaleAttempt(input: ExpireStaleAttemptInput): Promise<ExpireStaleAttemptResult>;
  expireAbandonedAttempts(
    input: ExpireAbandonedAttemptsInput,
  ): Promise<ExpireAbandonedAttemptsResult>;
  cancelAttempt(input: CancelAttemptInput): Promise<{ ok: true }>;
  claimStorageCleanup(input: ClaimStorageCleanupInput): Promise<StorageCleanupClaim[]>;
  completeStorageCleanup(input: CompleteStorageCleanupInput): Promise<CompleteStorageCleanupResult>;
}

export type IngestionRpcAdapterOptions = {
  /** Injectable for tests. Production callers should omit this. */
  transport?: IngestionServiceRoleTransport;
};

export function createIngestionRpcAdapter(
  options: IngestionRpcAdapterOptions = {},
): IngestionRpcAdapter {
  let transport: IngestionServiceRoleTransport | null = options.transport ?? null;

  function getTransport(): IngestionServiceRoleTransport {
    transport ??= createIngestionServiceRoleTransport();
    return transport;
  }

  async function call<T>(name: IngestionRpcName, schema: Parser<T>, args: Record<string, unknown>) {
    let response;

    try {
      response = await getTransport().rpc(name, args);
    } catch {
      throw new IngestionRpcError("rpc_unavailable");
    }

    if (response.error) {
      throw mapServiceRoleError(response.error);
    }

    const parsed = schema.safeParse(response.data);

    if (!parsed.success) {
      throw new IngestionRpcError("invalid_response");
    }

    return parsed.data;
  }

  return {
    async reserveAttempt(input) {
      const parsed = parseInput(reserveAttemptInputSchema, input);
      const result = await call("dawai_ingestion_reserve_attempt", reserveAttemptResponseSchema, {
        p_actor_id: parsed.actorId,
        p_source_id: parsed.sourceId,
        p_attempt_kind: parsed.attemptKind,
        p_requires_upload: parsed.requiresUpload,
        p_mime_type: parsed.mimeType,
        p_byte_size: parsed.byteSize,
        p_file_sha256: parsed.fileSha256,
        p_upload_expires_at: parsed.uploadExpiresAt,
      });

      return {
        attemptId: result.attempt_id,
        objectPath: result.object_path,
        status: result.status,
        uploadExpiresAt: result.upload_expires_at,
        deleteNotBefore: result.delete_not_before,
      };
    },

    async markUploadStaged(input) {
      const parsed = parseInput(markUploadStagedInputSchema, input);
      const result = await call(
        "dawai_ingestion_mark_upload_staged",
        markUploadStagedResponseSchema,
        {
          p_actor_id: parsed.actorId,
          p_attempt_id: parsed.attemptId,
          p_actual_byte_size: parsed.actualByteSize,
          p_actual_sha256: parsed.actualSha256,
          p_actual_mime_type: parsed.actualMimeType,
        },
      );

      return result;
    },

    async beginProcessing(input) {
      const parsed = parseInput(beginProcessingInputSchema, input);
      const result = await call("dawai_ingestion_begin_processing", beginProcessingResponseSchema, {
        p_actor_id: parsed.actorId,
        p_attempt_id: parsed.attemptId,
      });

      return {
        processingToken: result.processing_token,
        processingStartedAt: result.processing_started_at,
        processingDeadline: result.processing_deadline,
      };
    },

    async finalizeProcessing(input) {
      const parsed = parseInput(finalizeProcessingInputSchema, input);
      const result = await call(
        "dawai_ingestion_finalize_processing",
        finalizeProcessingResponseSchema,
        {
          p_actor_id: parsed.actorId,
          p_attempt_id: parsed.attemptId,
          p_processing_token: parsed.processingToken,
          p_extracted_text: parsed.extractedText,
          p_word_count: parsed.wordCount,
          p_content_hash: parsed.contentHash,
          p_byte_size: parsed.byteSize,
          p_mime_type: parsed.mimeType,
          p_page_count: parsed.pageCount,
        },
      );

      return result.ok
        ? { ok: true, contentVersion: result.content_version }
        : { ok: false, code: result.code };
    },

    async failProcessing(input) {
      const parsed = parseInput(failProcessingInputSchema, input);
      await call("dawai_ingestion_fail_processing", failProcessingResponseSchema, {
        p_actor_id: parsed.actorId,
        p_attempt_id: parsed.attemptId,
        p_processing_token: parsed.processingToken,
        p_failure_code: parsed.failureCode,
        p_failure_message: parsed.failureMessage,
      });

      return { ok: true };
    },

    async expireStaleAttempt(input) {
      const parsed = parseInput(expireStaleAttemptInputSchema, input);
      return call("dawai_ingestion_expire_stale_attempt", expireStaleAttemptResponseSchema, {
        p_actor_id: parsed.actorId,
        p_source_id: parsed.sourceId,
      });
    },

    async expireAbandonedAttempts(input) {
      const parsed = parseInput(expireAbandonedAttemptsInputSchema, input);
      const result = await call(
        "dawai_ingestion_expire_abandoned_attempts",
        expireAbandonedAttemptsResponseSchema,
        {
          p_actor_id: parsed.actorId,
          p_limit: parsed.limit ?? 10,
        },
      );

      return {
        expiredCount: result.expired_count,
        attemptIds: result.attempt_ids,
      };
    },

    async cancelAttempt(input) {
      const parsed = parseInput(cancelAttemptInputSchema, input);
      await call("dawai_ingestion_cancel_attempt", cancelAttemptResponseSchema, {
        p_actor_id: parsed.actorId,
        p_attempt_id: parsed.attemptId,
      });

      return { ok: true };
    },

    async claimStorageCleanup(input) {
      const parsed = parseInput(claimStorageCleanupInputSchema, input);
      const rows = await call(
        "dawai_ingestion_claim_storage_cleanup",
        claimStorageCleanupResponseSchema,
        {
          p_actor_id: parsed.actorId,
          p_limit: parsed.limit ?? 10,
        },
      );

      return rows.map((row) => ({
        ledgerId: row.ledger_id,
        bucketId: row.bucket_id,
        objectPath: row.object_path,
        attemptId: row.attempt_id,
        sourceId: row.source_id,
        claimToken: row.claim_token,
        deleteNotBefore: row.delete_not_before,
      }));
    },

    async completeStorageCleanup(input) {
      const parsed = parseInput(completeStorageCleanupInputSchema, input);
      const result = await call(
        "dawai_ingestion_complete_storage_cleanup",
        completeStorageCleanupResponseSchema,
        {
          p_actor_id: parsed.actorId,
          p_ledger_id: parsed.ledgerId,
          p_claim_token: parsed.claimToken,
          p_verified: parsed.verified,
          p_outcome: parsed.outcome ?? null,
          p_error: parsed.error ?? null,
        },
      );

      return result;
    },
  };
}
