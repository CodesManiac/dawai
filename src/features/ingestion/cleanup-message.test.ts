import { describe, expect, it } from "vitest";

import { deletionCleanupMessage, retryCleanupMessage } from "@/features/ingestion/cleanup-message";
import type { CleanupResult } from "@/server/documents/ingestion/service";

function cleanup(overrides: Partial<CleanupResult> = {}): CleanupResult {
  return {
    claimed: 0,
    deleted: 0,
    missing: 0,
    failed: 0,
    pending: 0,
    deferred: 0,
    nextEligibleAt: null,
    ...overrides,
  };
}

describe("cleanup result messages", () => {
  it("never claims Storage cleanup when the attempt could not be confirmed", () => {
    expect(deletionCleanupMessage("Source", null)).toBe(
      "Source deleted. Stored-file cleanup could not be confirmed; retry cleanup.",
    );
  });

  it("reports eligible cleanup as still pending after a deletion", () => {
    expect(deletionCleanupMessage("Source", cleanup({ claimed: 1, pending: 1 }))).toContain(
      "Stored-file cleanup is still pending",
    );
    expect(deletionCleanupMessage("Study pack", cleanup({ claimed: 1, pending: 1 }))).toContain(
      "1 file ready for cleanup",
    );
  });

  it("reports deferred cleanup separately after a deletion", () => {
    expect(
      deletionCleanupMessage(
        "Source",
        cleanup({ claimed: 1, deferred: 2, nextEligibleAt: "2026-11-09T13:00:00.000Z" }),
      ),
    ).toContain("2 files waiting for upload links to expire");
  });

  it("does not report completion when a cleanup attempt failed", () => {
    expect(deletionCleanupMessage("Source", cleanup({ claimed: 1, failed: 1 }))).toBe(
      "Source deleted. Stored-file cleanup did not finish; retry cleanup.",
    );
  });

  it("reports completed Storage cleanup only when nothing remains", () => {
    expect(deletionCleanupMessage("Source", cleanup({ claimed: 1, deleted: 1 }))).toBe(
      "Source deleted. Stored-file cleanup completed.",
    );
  });

  it("does not imply Storage cleanup for a source with no stored file", () => {
    expect(deletionCleanupMessage("Source", cleanup())).toBe("Source deleted.");
  });

  it("does not report retry success while eligible work remains", () => {
    expect(retryCleanupMessage(cleanup({ claimed: 10, pending: 2 }))).toContain(
      "still need cleanup",
    );
    expect(retryCleanupMessage(cleanup({ claimed: 10, pending: 2 }))).toContain("Try again.");
  });

  it("does not report retry success while deferred work remains", () => {
    const message = retryCleanupMessage(
      cleanup({ deferred: 1, nextEligibleAt: "2026-11-09T13:00:00.000Z" }),
    );

    expect(message).toContain("queued until the signed-upload link expires");
    expect(message).toContain("Try again later.");
    expect(message).not.toContain("completed");
  });

  it("reports retry completion only when the ledger is clear", () => {
    expect(retryCleanupMessage(cleanup({ claimed: 1, deleted: 1 }))).toBe(
      "Stored-file cleanup completed.",
    );
  });
});
