import "server-only";

import { RepositoryError } from "@/server/db/errors";
import { isSourceExtractionError, extractionErrorMessage } from "@/server/documents/parsers";
import {
  INGESTION_ERROR_CODES,
  IngestionRpcError,
  ingestionErrorMessage,
  type IngestionErrorCode,
} from "@/server/documents/ingestion/rpc-adapter";
import {
  IngestionStorageTransportError,
  type StorageTransportErrorCode,
} from "@/server/supabase/service-role";

/**
 * Safe operation-level errors for the local ingestion workflow.
 *
 * Database RPC errors already use stable codes. The additional codes cover the
 * fetcher, Storage, file-signature validation, and the overall processing
 * deadline. Raw provider/Postgres/parser messages are never forwarded.
 */
export const INGESTION_OPERATION_EXTRA_CODES = [
  "fetch_invalid_url",
  "fetch_private_address",
  "fetch_dns_failure",
  "fetch_unsafe_redirect",
  "fetch_unsupported_content_type",
  "fetch_too_large",
  "fetch_timeout",
  "fetch_http_error",
  "fetch_unavailable",
  "storage_invalid_path",
  "storage_not_found",
  "storage_unavailable",
  "file_signature_mismatch",
  "deadline_exceeded",
  "extraction_failed",
  "attempt_metadata_missing",
  "source_has_no_storage",
  "limit_reached",
  "cleanup_incomplete",
  "configuration_error",
] as const;

export type IngestionOperationExtraCode = (typeof INGESTION_OPERATION_EXTRA_CODES)[number];
export type IngestionOperationErrorCode = IngestionErrorCode | IngestionOperationExtraCode;

const EXTRA_MESSAGES: Record<IngestionOperationExtraCode, string> = {
  fetch_invalid_url: "Enter a public http(s) URL.",
  fetch_private_address: "This URL points to a private or reserved network address.",
  fetch_dns_failure: "The URL host could not be resolved.",
  fetch_unsafe_redirect: "The URL redirected somewhere that is not allowed.",
  fetch_unsupported_content_type: "Only public static HTML pages are supported.",
  fetch_too_large: "This page is larger than the 10 MiB limit.",
  fetch_timeout: "The page took too long to load. Try again.",
  fetch_http_error: "The page could not be fetched.",
  fetch_unavailable: "The page could not be fetched. Try again.",
  storage_invalid_path: "The Storage path was invalid.",
  storage_not_found: "The stored file could not be found.",
  storage_unavailable: "Storage is unavailable. Try again.",
  file_signature_mismatch: "The uploaded file does not match its declared type or checksum.",
  deadline_exceeded: "Processing exceeded its deadline. Try again.",
  extraction_failed: "This source could not be read.",
  attempt_metadata_missing: "The upload attempt is missing required metadata.",
  source_has_no_storage: "This source has no stored file.",
  limit_reached: "You have reached the maximum allowed for this action.",
  cleanup_incomplete: "Some stored files still need cleanup. Try again.",
  configuration_error: "The ingestion service is not configured correctly.",
};

export const INGESTION_OPERATION_ERROR_CODES = [
  ...INGESTION_ERROR_CODES,
  ...INGESTION_OPERATION_EXTRA_CODES,
] as const;

export class IngestionOperationError extends Error {
  readonly code: IngestionOperationErrorCode;

  constructor(code: IngestionOperationErrorCode, message?: string, options?: ErrorOptions) {
    super(message ?? ingestionOperationErrorMessage(code), options);
    this.name = "IngestionOperationError";
    this.code = code;
  }
}

export function ingestionOperationErrorMessage(code: IngestionOperationErrorCode): string {
  if ((INGESTION_ERROR_CODES as readonly string[]).includes(code)) {
    return ingestionErrorMessage(code as IngestionErrorCode);
  }

  return EXTRA_MESSAGES[code as IngestionOperationExtraCode];
}

function mapStorageCode(code: StorageTransportErrorCode): IngestionOperationExtraCode {
  switch (code) {
    case "invalid_path":
      return "storage_invalid_path";
    case "not_found":
      return "storage_not_found";
    case "unavailable":
      return "storage_unavailable";
    case "unknown":
      return "storage_unavailable";
  }
}

export function toIngestionOperationError(error: unknown): IngestionOperationError {
  if (error instanceof IngestionOperationError) {
    return error;
  }

  if (error instanceof IngestionRpcError) {
    return new IngestionOperationError(error.code, undefined, { cause: error });
  }

  if (error instanceof IngestionStorageTransportError) {
    return new IngestionOperationError(mapStorageCode(error.code), undefined, { cause: error });
  }

  if (isSourceExtractionError(error)) {
    return new IngestionOperationError("extraction_failed", extractionErrorMessage(error.code), {
      cause: error,
    });
  }

  if (error instanceof RepositoryError) {
    switch (error.code) {
      case "not_found":
        return new IngestionOperationError("source_not_found", undefined, { cause: error });
      case "forbidden":
        return new IngestionOperationError("permission_denied", undefined, { cause: error });
      case "limit_reached":
        return new IngestionOperationError("limit_reached", undefined, { cause: error });
      case "conflict":
        return new IngestionOperationError("conflict", undefined, { cause: error });
      case "invalid_input":
        return new IngestionOperationError("invalid_input", undefined, { cause: error });
      case "unavailable":
        return new IngestionOperationError("rpc_unavailable", undefined, { cause: error });
      case "unknown":
        return new IngestionOperationError("rpc_unavailable", undefined, { cause: error });
    }
  }

  return new IngestionOperationError("rpc_unavailable", undefined, { cause: error });
}
