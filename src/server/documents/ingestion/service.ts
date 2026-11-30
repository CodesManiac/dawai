import "server-only";

import { summarizeRemainingCleanup } from "@/server/db/cleanup";
import type { LearningRepositories } from "@/server/db/contracts";
import type { Source } from "@/server/db/types";
import { IngestionDeadline } from "@/server/documents/ingestion/deadline";
import {
  IngestionOperationError,
  toIngestionOperationError,
} from "@/server/documents/ingestion/errors";
import {
  documentMimeFromFileName,
  isSupportedDocumentMimeType,
  normalizeMimeType,
  parserFormatForMimeType,
  validateUploadedBytes,
} from "@/server/documents/ingestion/mime";
import { fetchPublicHtml, type FetchedPublicHtml } from "@/server/documents/ingestion/public-html";
import { validatePublicHttpUrl } from "@/server/documents/ingestion/public-address";
import {
  createIngestionRpcAdapter,
  type BeginProcessingResult,
  type IngestionRpcAdapter,
  type ReserveAttemptResult,
} from "@/server/documents/ingestion/rpc-adapter";
import {
  createIngestionStorageAdapter,
  type IngestionStorageAdapter,
} from "@/server/documents/ingestion/storage-adapter";
import {
  extractSource,
  MAX_EXTRACTED_CHARACTERS,
  MAX_FILE_BYTES,
  type ParserFormat,
} from "@/server/documents/parsers";

/** The signed-upload token is valid for two hours; leave a safety margin. */
export const UPLOAD_TOKEN_TTL_MS = 2 * 60 * 60 * 1000 + 4 * 60 * 1000;

/** Local ceiling for one request, even before PostgreSQL issues its lease. */
export const LOCAL_INGESTION_BUDGET_MS = 60_000;

/**
 * Best-effort cleanup is deliberately small and time-boxed. It runs after an
 * authenticated ingestion action, so it must not turn ordinary ingestion into
 * an unbounded Storage operation. The explicit cleanup retry remains the
 * fallback for anything this budget cannot finish.
 */
export const BEST_EFFORT_CLEANUP_LIMIT = 2;
export const BEST_EFFORT_CLEANUP_BUDGET_MS = 2_000;

/** Source and study-pack deletion may attempt more rows, but must not hang the request. */
export const DELETE_CLEANUP_BUDGET_MS = 5_000;

/** An explicit user-triggered retry gets a larger, still bounded window. */
export const EXPLICIT_CLEANUP_BUDGET_MS = 10_000;

export type DocumentFileInput = {
  fileName: string;
  mimeType: string;
  byteSize: number;
  sha256: string;
};

export type StartTextSourceInput = {
  studyPackId: string;
  title: string;
  text: string;
};

export type StartWebpageSourceInput = {
  studyPackId: string;
  title: string;
  url: string;
};

export type StartDocumentSourceInput = {
  studyPackId: string;
  title: string;
  file: DocumentFileInput;
};

export type IngestionResult = {
  sourceId: string;
  studyPackId: string;
  attemptId: string;
  status: "ready";
  contentVersion: number;
};

export type DocumentUploadPreparation = {
  sourceId: string;
  studyPackId: string;
  attemptId: string;
  signedUrl: string;
  objectPath: string;
  uploadExpiresAt: string;
};

export type RetrySourceResult =
  | { mode: "upload"; upload: DocumentUploadPreparation }
  | { mode: "processed"; result: IngestionResult };

export type CleanupResult = {
  claimed: number;
  deleted: number;
  missing: number;
  failed: number;
  /**
   * Remaining rows that are eligible now (or already leased), including work
   * outside the processed batch. This is read back from the ledger after the
   * attempt, not inferred from the batch size.
   */
  pending: number;
  /** Remaining rows whose signed-upload token has not expired yet. */
  deferred: number;
  /** Earliest time deferred rows become eligible, if any. */
  nextEligibleAt: string | null;
};

export type DeleteSourceResult = {
  /**
   * `null` means the database deletion succeeded but Storage cleanup could not
   * be started or confirmed. The durable ledger remains available for retry.
   */
  cleanup: CleanupResult | null;
  studyPackId: string;
};

export type DownloadUrlResult = {
  signedUrl: string;
  expiresInSeconds: number;
};

export type IngestionService = {
  startTextSource(input: StartTextSourceInput): Promise<IngestionResult>;
  startWebpageSource(input: StartWebpageSourceInput): Promise<IngestionResult>;
  startDocumentSource(input: StartDocumentSourceInput): Promise<DocumentUploadPreparation>;
  completeDocumentUpload(input: { sourceId: string; attemptId: string }): Promise<IngestionResult>;
  retrySource(input: { sourceId: string; file?: DocumentFileInput }): Promise<RetrySourceResult>;
  cancelAttempt(input: { attemptId: string }): Promise<void>;
  deleteSource(input: { sourceId: string }): Promise<DeleteSourceResult>;
  runStorageCleanup(input?: { limit?: number; budgetMs?: number }): Promise<CleanupResult>;
  runBestEffortCleanup(): Promise<CleanupResult | null>;
  createDownloadUrl(input: { sourceId: string }): Promise<DownloadUrlResult>;
};

type CleanupOptions = {
  budgetMs?: number;
};

export type IngestionServiceOptions = {
  actorId: string;
  repositories: LearningRepositories;
  rpc?: IngestionRpcAdapter;
  storage?: IngestionStorageAdapter;
  fetchHtml?: typeof fetchPublicHtml;
  now?: () => number;
};

type ContentLoader = (deadline: IngestionDeadline) => Promise<{
  bytes: Uint8Array;
  format: ParserFormat;
  htmlCharset?: string;
  mimeType: string;
}>;

function isSha256(value: string): boolean {
  return /^[0-9a-f]{64}$/.test(value);
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Resolve the attempt id embedded in a source's Storage path.
 *
 * The database generates `${ownerId}/${sourceId}/${attemptId}/original`, but a
 * download request must not trust that invariant blindly: a broader-than-
 * intended grant, a legacy row, or a database bug must not let the service sign
 * an arbitrary object path with the service role. Cross-owner paths are
 * reported as `source_not_found` so they do not reveal another user's row.
 */
function authorizedDownloadPath(
  source: Source,
  actorId: string,
): { attemptId: string; storagePath: string } {
  if (source.userId !== actorId) {
    throw new IngestionOperationError("source_not_found");
  }

  if (source.type !== "document" || !source.storagePath) {
    throw new IngestionOperationError("source_has_no_storage");
  }

  const storagePath = source.storagePath;
  const segments = storagePath.split("/");

  if (segments.length !== 4 || segments[3] !== "original") {
    throw new IngestionOperationError("storage_invalid_path");
  }

  const [ownerId, sourceId, attemptId] = segments;

  if (
    ownerId !== actorId ||
    sourceId !== source.id ||
    attemptId === undefined ||
    !UUID_PATTERN.test(attemptId)
  ) {
    throw new IngestionOperationError("storage_invalid_path");
  }

  return { attemptId, storagePath };
}

function normalizeFileInput(input: DocumentFileInput): DocumentFileInput & {
  mimeType: string;
} {
  const declared = normalizeMimeType(input.mimeType);
  const mimeType = declared || documentMimeFromFileName(input.fileName) || "";

  if (!isSupportedDocumentMimeType(mimeType)) {
    throw new IngestionOperationError("unsupported_mime_type");
  }

  if (!Number.isInteger(input.byteSize) || input.byteSize < 1 || input.byteSize > MAX_FILE_BYTES) {
    throw new IngestionOperationError("invalid_byte_size");
  }

  if (!isSha256(input.sha256.toLowerCase())) {
    throw new IngestionOperationError("invalid_file_sha256");
  }

  return {
    fileName: input.fileName.trim().slice(0, 255) || "upload",
    mimeType,
    byteSize: input.byteSize,
    sha256: input.sha256.toLowerCase(),
  };
}

function minDeadlineIso(leftMs: number, rightIso: string): string {
  const rightMs = Date.parse(rightIso);

  if (Number.isNaN(rightMs)) {
    throw new IngestionOperationError("invalid_response");
  }

  return new Date(Math.min(leftMs, rightMs)).toISOString();
}

export function createIngestionService(options: IngestionServiceOptions): IngestionService {
  const { actorId, repositories } = options;
  const now = options.now ?? Date.now;
  let rpc = options.rpc;
  let storage = options.storage;
  const fetchHtml = options.fetchHtml ?? fetchPublicHtml;

  function getRpc(): IngestionRpcAdapter {
    rpc ??= createIngestionRpcAdapter();
    return rpc;
  }

  function getStorage(): IngestionStorageAdapter {
    storage ??= createIngestionStorageAdapter();
    return storage;
  }

  function newLocalDeadline(): IngestionDeadline {
    return new IngestionDeadline(new Date(now() + LOCAL_INGESTION_BUDGET_MS).toISOString(), now);
  }

  async function bestEffortCancel(attemptId: string): Promise<void> {
    try {
      await getRpc().cancelAttempt({ actorId, attemptId });
    } catch {
      // A failed cancellation is surfaced by the durable cleanup ledger and the
      // next explicit cleanup attempt, not by pretending the object is gone.
    }
  }

  async function bestEffortDeleteSource(sourceId: string): Promise<void> {
    try {
      await repositories.sources.delete(sourceId);
    } catch {
      // The original failure is more useful than a secondary cleanup failure.
    }
  }

  async function reserveAttempt(
    source: Source,
    input: {
      requiresUpload: boolean;
      mimeType: string;
      byteSize: number | null;
      fileSha256: string | null;
      uploadExpiresAt: string | null;
    },
  ): Promise<ReserveAttemptResult> {
    try {
      await getRpc().expireStaleAttempt({ actorId, sourceId: source.id });
    } catch {
      // A non-stale attempt is expected to reject this call. Reservation below
      // still applies the authoritative one-open-attempt constraint.
    }

    try {
      await getRpc().expireAbandonedAttempts({ actorId, limit: 10 });
    } catch {
      // Best-effort quota recovery; reserve itself re-checks every limit.
    }

    return getRpc().reserveAttempt({
      actorId,
      sourceId: source.id,
      attemptKind: source.status === "ready" ? "replace" : "create",
      requiresUpload: input.requiresUpload,
      mimeType: input.mimeType,
      byteSize: input.byteSize,
      fileSha256: input.fileSha256,
      uploadExpiresAt: input.uploadExpiresAt,
    });
  }

  async function processAttempt(input: {
    source: Source;
    attemptId: string;
    loader: ContentLoader;
    localDeadline: IngestionDeadline;
  }): Promise<IngestionResult> {
    let started: BeginProcessingResult;

    try {
      started = await getRpc().beginProcessing({ actorId, attemptId: input.attemptId });
    } catch (error) {
      await bestEffortCancel(input.attemptId);
      throw toIngestionOperationError(error);
    }

    const effectiveDeadline = new IngestionDeadline(
      minDeadlineIso(input.localDeadline.expiresAtMs, started.processingDeadline),
      now,
    );
    let finalizeAttempted = false;

    try {
      effectiveDeadline.assertActive(now);
      const content = await input.loader(effectiveDeadline);
      effectiveDeadline.assertActive(now);

      const extraction = await effectiveDeadline.run(
        extractSource({
          format: content.format,
          bytes: content.bytes,
          htmlCharset: content.htmlCharset,
        }),
        now,
      );
      effectiveDeadline.assertActive(now);

      const finalized = await getRpc().finalizeProcessing({
        actorId,
        attemptId: input.attemptId,
        processingToken: started.processingToken,
        extractedText: extraction.text,
        wordCount: extraction.wordCount,
        contentHash: extraction.contentHash,
        byteSize: content.bytes.byteLength,
        mimeType: content.mimeType,
        pageCount: extraction.metadata.pageCount ?? null,
      });
      finalizeAttempted = true;

      if (!finalized.ok) {
        throw new IngestionOperationError(finalized.code);
      }

      return {
        sourceId: input.source.id,
        studyPackId: input.source.studyPackId,
        attemptId: input.attemptId,
        status: "ready",
        contentVersion: finalized.contentVersion,
      };
    } catch (error) {
      const operationError =
        effectiveDeadline.signal.aborted &&
        !(error instanceof IngestionOperationError && error.code === "deadline_exceeded")
          ? new IngestionOperationError("deadline_exceeded", undefined, { cause: error })
          : toIngestionOperationError(error);

      if (!finalizeAttempted) {
        try {
          await getRpc().failProcessing({
            actorId,
            attemptId: input.attemptId,
            processingToken: started.processingToken,
            failureCode: operationError.code,
            failureMessage: operationError.message.slice(0, 2000),
          });
        } catch {
          // The lease and stale-attempt recovery remain the authoritative
          // fallback if the failure write itself cannot complete.
        }
      }

      throw operationError;
    } finally {
      effectiveDeadline.dispose();
    }
  }

  async function prepareDocumentUpload(
    source: Source,
    fileInput: DocumentFileInput,
    deleteSourceOnFailure: boolean,
  ): Promise<DocumentUploadPreparation> {
    const file = normalizeFileInput(fileInput);
    const uploadExpiresAt = new Date(now() + UPLOAD_TOKEN_TTL_MS).toISOString();
    let reservation: ReserveAttemptResult;

    try {
      reservation = await reserveAttempt(source, {
        requiresUpload: true,
        mimeType: file.mimeType,
        byteSize: file.byteSize,
        fileSha256: file.sha256,
        uploadExpiresAt,
      });
    } catch (error) {
      if (deleteSourceOnFailure) {
        await bestEffortDeleteSource(source.id);
      }

      throw toIngestionOperationError(error);
    }

    if (!reservation.objectPath || !reservation.uploadExpiresAt) {
      await bestEffortCancel(reservation.attemptId);
      if (deleteSourceOnFailure) {
        await bestEffortDeleteSource(source.id);
      }

      throw new IngestionOperationError("invalid_response");
    }

    try {
      const signed = await getStorage().createSignedUploadUrl(reservation.objectPath);

      return {
        sourceId: source.id,
        studyPackId: source.studyPackId,
        attemptId: reservation.attemptId,
        signedUrl: signed.signedUrl,
        objectPath: reservation.objectPath,
        uploadExpiresAt: reservation.uploadExpiresAt,
      };
    } catch (error) {
      await bestEffortCancel(reservation.attemptId);
      if (deleteSourceOnFailure) {
        await bestEffortDeleteSource(source.id);
      }

      throw toIngestionOperationError(error);
    }
  }

  async function processSource(
    source: Source,
    mimeType: string,
    loader: (deadline: IngestionDeadline) => Promise<{
      bytes: Uint8Array;
      format: ParserFormat;
      htmlCharset?: string;
    }>,
  ): Promise<IngestionResult> {
    const localDeadline = newLocalDeadline();
    let reservation: ReserveAttemptResult | null = null;

    try {
      reservation = await reserveAttempt(source, {
        requiresUpload: false,
        mimeType,
        byteSize: null,
        fileSha256: null,
        uploadExpiresAt: null,
      });

      return await processAttempt({
        source,
        attemptId: reservation.attemptId,
        localDeadline,
        loader: async (deadline) => {
          const content = await loader(deadline);
          return {
            ...content,
            mimeType,
          };
        },
      });
    } catch (error) {
      throw toIngestionOperationError(error);
    } finally {
      localDeadline.dispose();
    }
  }

  async function createSourceAndProcess(
    sourceInput: Parameters<LearningRepositories["sources"]["create"]>[0],
    mimeType: string,
    loader: (deadline: IngestionDeadline) => Promise<{
      bytes: Uint8Array;
      format: ParserFormat;
      htmlCharset?: string;
    }>,
  ): Promise<IngestionResult> {
    const source = await repositories.sources.create(sourceInput);

    try {
      return await processSource(source, mimeType, loader);
    } catch (error) {
      // A reservation failure leaves no attempt behind. A processing failure
      // is intentionally retained as a failed source so the user can retry.
      const hasAttempt = await repositories.sourceAttempts
        .listBySourceIds([source.id])
        .then((attempts) => attempts.length > 0)
        .catch(() => true);

      if (!hasAttempt) {
        await bestEffortDeleteSource(source.id);
      }

      throw toIngestionOperationError(error);
    }
  }

  async function runCleanup(limit: number, options: CleanupOptions = {}): Promise<CleanupResult> {
    const cleanupDeadline = options.budgetMs
      ? new IngestionDeadline(new Date(now() + options.budgetMs).toISOString(), now)
      : null;

    try {
      const claims = cleanupDeadline
        ? await cleanupDeadline.run(getRpc().claimStorageCleanup({ actorId, limit }), now)
        : await getRpc().claimStorageCleanup({ actorId, limit });
      const result: CleanupResult = {
        claimed: claims.length,
        deleted: 0,
        missing: 0,
        failed: 0,
        pending: 0,
        deferred: 0,
        nextEligibleAt: null,
      };

      for (const claim of claims) {
        // Leave unprocessed claims leased in PostgreSQL. The claim lease is the
        // concurrency fence; a later cleanup can reclaim them safely.
        if (cleanupDeadline && cleanupDeadline.remainingMs(now) <= 0) {
          continue;
        }

        try {
          const deleteOperation = getStorage().deleteObject(claim.bucketId, claim.objectPath);
          const outcome = cleanupDeadline
            ? await cleanupDeadline.run(deleteOperation, now)
            : await deleteOperation;
          const completeOperation = getRpc().completeStorageCleanup({
            actorId,
            ledgerId: claim.ledgerId,
            claimToken: claim.claimToken,
            verified: true,
            outcome,
          });
          const completed = cleanupDeadline
            ? await cleanupDeadline.run(completeOperation, now)
            : await completeOperation;

          if (completed.ok && completed.state === "deleted") {
            if (outcome === "deleted") {
              result.deleted += 1;
            } else {
              result.missing += 1;
            }
          }
        } catch (error) {
          const operationError = toIngestionOperationError(error);

          // A deadline is not a verified deletion failure. Do not complete the
          // ledger with verified=false or claim the object is gone; let the
          // lease expire so a later retry can observe the real Storage state.
          if (operationError.code === "deadline_exceeded") {
            continue;
          }

          result.failed += 1;

          try {
            await getRpc().completeStorageCleanup({
              actorId,
              ledgerId: claim.ledgerId,
              claimToken: claim.claimToken,
              verified: false,
              error: operationError.code,
            });
          } catch {
            // The claim lease expires and a later retry can claim it again.
          }
        }
      }

      // Report what is actually left in the durable ledger, including rows that
      // were outside this bounded batch or are still leased.
      const remaining = summarizeRemainingCleanup(
        await repositories.storageCleanup.listOpen(),
        now(),
      );

      return {
        ...result,
        pending: remaining.pending,
        deferred: remaining.deferred,
        nextEligibleAt: remaining.nextEligibleAt,
      };
    } finally {
      cleanupDeadline?.dispose();
    }
  }

  return {
    async startTextSource(input) {
      const text = input.text;

      if (text.trim().length === 0) {
        throw new IngestionOperationError("invalid_input");
      }

      if (text.length > MAX_EXTRACTED_CHARACTERS) {
        throw new IngestionOperationError("invalid_input");
      }

      const bytes = new TextEncoder().encode(text);

      return createSourceAndProcess(
        {
          studyPackId: input.studyPackId,
          type: "text",
          title: input.title,
          textContent: text,
          metadata: { characterCount: Array.from(text).length },
        },
        "text/plain",
        async () => ({ bytes, format: "txt" }),
      );
    },

    async startWebpageSource(input) {
      const url = validatePublicHttpUrl(input.url).toString();

      return createSourceAndProcess(
        {
          studyPackId: input.studyPackId,
          type: "webpage",
          title: input.title,
          sourceUrl: url,
          metadata: {},
        },
        "text/html",
        async (deadline) => {
          const fetched: FetchedPublicHtml = await fetchHtml(url, {
            signal: deadline.signal,
            timeoutMs: Math.max(1, deadline.remainingMs(now)),
          });

          return {
            bytes: fetched.bytes,
            format: "html",
            htmlCharset: fetched.charset ?? undefined,
          };
        },
      );
    },

    async startDocumentSource(input) {
      // Validate the file descriptor before creating a source row so an
      // unsupported type or checksum never leaves an orphan source behind.
      normalizeFileInput(input.file);
      const source = await repositories.sources.create({
        studyPackId: input.studyPackId,
        type: "document",
        title: input.title,
        metadata: {
          originalFileName: input.file.fileName.trim().slice(0, 255),
        },
      });

      return prepareDocumentUpload(source, input.file, true);
    },

    async completeDocumentUpload(input) {
      const localDeadline = newLocalDeadline();
      const attemptId = input.attemptId;
      let cancellableAttemptId: string | null = null;

      try {
        const [source, attempt] = await Promise.all([
          repositories.sources.getById(input.sourceId),
          repositories.sourceAttempts.getById(input.attemptId),
        ]);

        if (!source || !attempt || attempt.sourceId !== source.id) {
          throw new IngestionOperationError("attempt_not_found");
        }

        if (!attempt.requiresUpload || !attempt.storagePath) {
          throw new IngestionOperationError("attempt_metadata_missing");
        }

        if (
          !attempt.byteSize ||
          !attempt.fileSha256 ||
          !attempt.mimeType ||
          attempt.status !== "reserved"
        ) {
          throw new IngestionOperationError(
            attempt.status === "uploaded" || attempt.status === "processing"
              ? "attempt_in_progress"
              : "attempt_not_reserved_upload",
          );
        }

        // Only an attempt that belongs to this source and is still waiting for
        // its upload may be cancelled by this flow. Never cancel an unrelated
        // attempt because the caller supplied mismatched ids.
        cancellableAttemptId = attemptId;

        let object;

        try {
          object = await getStorage().downloadObject(attempt.storagePath, localDeadline.signal);
        } catch (error) {
          if (localDeadline.signal.aborted) {
            throw new IngestionOperationError("deadline_exceeded", undefined, { cause: error });
          }

          throw toIngestionOperationError(error);
        }

        localDeadline.assertActive(now);

        const verified = validateUploadedBytes({
          bytes: object.bytes,
          expectedByteSize: attempt.byteSize,
          expectedSha256: attempt.fileSha256,
          expectedMimeType: attempt.mimeType,
        });

        const staged = await getRpc().markUploadStaged({
          actorId,
          attemptId,
          actualByteSize: verified.byteSize,
          actualSha256: verified.sha256,
          actualMimeType: verified.mimeType,
        });

        if (!staged.ok) {
          throw new IngestionOperationError(staged.code);
        }

        const format = parserFormatForMimeType(verified.mimeType);

        if (!format || format === "html") {
          throw new IngestionOperationError("unsupported_mime_type");
        }

        return await processAttempt({
          source,
          attemptId,
          localDeadline,
          loader: async () => ({
            bytes: object.bytes,
            format,
            mimeType: verified.mimeType,
          }),
        });
      } catch (error) {
        const operationError = toIngestionOperationError(error);

        // Before processing starts, cancellation releases the open upload
        // attempt. After processing starts, processAttempt owns failure.
        if (
          cancellableAttemptId &&
          operationError.code !== "attempt_in_progress" &&
          operationError.code !== "attempt_not_reserved_upload"
        ) {
          await bestEffortCancel(cancellableAttemptId);
        }

        throw operationError;
      } finally {
        localDeadline.dispose();
      }
    },

    async retrySource(input) {
      const source = await repositories.sources.getById(input.sourceId);

      if (!source) {
        throw new IngestionOperationError("source_not_found");
      }

      if (source.type === "document") {
        if (!input.file) {
          throw new IngestionOperationError("upload_required");
        }

        const upload = await prepareDocumentUpload(source, input.file, false);
        return { mode: "upload", upload };
      }

      if (source.type === "text") {
        if (!source.textContent || source.textContent.trim().length === 0) {
          throw new IngestionOperationError("source_locator_missing");
        }

        const bytes = new TextEncoder().encode(source.textContent);
        const result = await processSource(source, "text/plain", async () => ({
          bytes,
          format: "txt",
        }));

        return { mode: "processed", result };
      }

      if (source.type === "webpage") {
        if (!source.sourceUrl) {
          throw new IngestionOperationError("source_locator_missing");
        }

        const url = validatePublicHttpUrl(source.sourceUrl).toString();
        const result = await processSource(source, "text/html", async (deadline) => {
          const fetched = await fetchHtml(url, {
            signal: deadline.signal,
            timeoutMs: Math.max(1, deadline.remainingMs(now)),
          });

          return {
            bytes: fetched.bytes,
            format: "html",
            htmlCharset: fetched.charset ?? undefined,
          };
        });

        return { mode: "processed", result };
      }

      throw new IngestionOperationError("unsupported_source_type");
    },

    async cancelAttempt(input) {
      try {
        await getRpc().cancelAttempt({ actorId, attemptId: input.attemptId });
      } catch (error) {
        throw toIngestionOperationError(error);
      }
    },

    async runStorageCleanup(input = {}) {
      return runCleanup(input.limit ?? 10, {
        budgetMs: input.budgetMs,
      });
    },

    async runBestEffortCleanup() {
      try {
        return await runCleanup(BEST_EFFORT_CLEANUP_LIMIT, {
          budgetMs: BEST_EFFORT_CLEANUP_BUDGET_MS,
        });
      } catch {
        // This is opportunistic work. The ledger and explicit retry remain the
        // source of truth when the bounded attempt cannot start or finish.
        return null;
      }
    },

    async deleteSource(input) {
      const source = await repositories.sources.getById(input.sourceId);

      if (!source) {
        throw new IngestionOperationError("source_not_found");
      }

      const deleted = await repositories.sources.delete(input.sourceId);

      if (!deleted) {
        throw new IngestionOperationError("source_not_found");
      }

      let cleanup: CleanupResult | null = null;

      try {
        cleanup = await runCleanup(10, { budgetMs: DELETE_CLEANUP_BUDGET_MS });
      } catch {
        // The source row is already gone. Returning an action error here would
        // falsely suggest the deletion failed; the ledger keeps cleanup
        // retryable and the action reports the unconfirmed Storage state.
        cleanup = null;
      }

      return {
        studyPackId: source.studyPackId,
        cleanup,
      };
    },

    async createDownloadUrl(input) {
      const source = await repositories.sources.getById(input.sourceId);

      if (!source) {
        throw new IngestionOperationError("source_not_found");
      }

      if (source.status !== "ready") {
        throw new IngestionOperationError("invalid_source_state");
      }

      const { attemptId, storagePath } = authorizedDownloadPath(source, actorId);
      const attempt = await repositories.sourceAttempts.getById(attemptId);

      // Cross-check the path against the authoritative attempt row. A path that
      // is not the ready attempt that produced this source is rejected even if
      // the source row itself was readable or writable more broadly than RLS
      // intended.
      if (
        !attempt ||
        attempt.userId !== actorId ||
        attempt.sourceId !== source.id ||
        attempt.storagePath !== storagePath ||
        attempt.status !== "ready"
      ) {
        throw new IngestionOperationError("storage_invalid_path");
      }

      const signed = await getStorage().createSignedDownloadUrl(storagePath);

      return {
        signedUrl: signed.signedUrl,
        expiresInSeconds: 60,
      };
    },
  };
}
