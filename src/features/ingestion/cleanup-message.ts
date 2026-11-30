import type { CleanupResult } from "@/server/documents/ingestion/service";

type DeletionSubject = "Source" | "Study pack";

function pendingParts(cleanup: CleanupResult): string[] {
  const parts: string[] = [];

  if (cleanup.pending > 0) {
    parts.push(`${cleanup.pending} file${cleanup.pending === 1 ? "" : "s"} ready for cleanup`);
  }

  if (cleanup.deferred > 0) {
    parts.push(
      `${cleanup.deferred} file${cleanup.deferred === 1 ? "" : "s"} waiting for upload links to expire`,
    );
  }

  return parts;
}

/**
 * Keep the database deletion result separate from Storage cleanup. Deleting a
 * source or pack never claims that its objects are gone before the durable
 * ledger records a verified outcome.
 */
export function deletionCleanupMessage(
  subject: DeletionSubject,
  cleanup: CleanupResult | null,
): string {
  if (cleanup === null) {
    return `${subject} deleted. Stored-file cleanup could not be confirmed; retry cleanup.`;
  }

  const parts = pendingParts(cleanup);

  if (parts.length > 0) {
    return `${subject} deleted. Stored-file cleanup is still pending: ${parts.join(" and ")}. Retry cleanup.`;
  }

  if (cleanup.failed > 0) {
    return `${subject} deleted. Stored-file cleanup did not finish; retry cleanup.`;
  }

  if (cleanup.claimed > 0) {
    return `${subject} deleted. Stored-file cleanup completed.`;
  }

  return `${subject} deleted.`;
}

/**
 * A retry is only "completed" when the ledger reports no eligible or deferred
 * work left. A bounded batch can leave rows outside the batch.
 */
export function retryCleanupMessage(cleanup: CleanupResult): string {
  const parts = pendingParts(cleanup);

  if (cleanup.pending > 0) {
    return `Some stored files still need cleanup: ${parts.join(" and ")}. Try again.`;
  }

  if (cleanup.deferred > 0) {
    return `Stored-file cleanup is queued until the signed-upload link expires: ${parts.join(" and ")}. Try again later.`;
  }

  if (cleanup.failed > 0) {
    return "Stored-file cleanup did not finish for every file. Try again.";
  }

  return "Stored-file cleanup completed.";
}
