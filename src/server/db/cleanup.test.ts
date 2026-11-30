import { describe, expect, it } from "vitest";

import { isPendingCleanupState, summarizeRemainingCleanup } from "@/server/db/cleanup";
import type { StorageCleanupEntry, StorageCleanupState } from "@/server/db/types";

const NOW = Date.parse("2026-11-09T12:00:00.000Z");
const NOW_ISO = new Date(NOW).toISOString();

function entry(state: StorageCleanupState, deleteNotBefore = NOW_ISO): StorageCleanupEntry {
  return {
    id: `${state}-${deleteNotBefore}`,
    userId: "11111111-1111-4111-8111-111111111111",
    sourceId: "22222222-2222-4222-8222-222222222222",
    attemptId: null,
    bucketId: "source-files",
    objectPath: "object",
    state,
    byteSize: 1,
    deleteRequestedAt: NOW_ISO,
    deleteNotBefore,
    deletedAt: null,
    deleteVerifiedAt: null,
    deleteVerification: null,
    retryCount: 0,
    lastError: null,
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
  };
}

describe("remaining cleanup summary", () => {
  it("only treats delete_pending and deleting as cleanup debt", () => {
    expect(isPendingCleanupState("delete_pending")).toBe(true);
    expect(isPendingCleanupState("deleting")).toBe(true);
    expect(isPendingCleanupState("active")).toBe(false);
    expect(isPendingCleanupState("reserved")).toBe(false);
    expect(isPendingCleanupState("staged")).toBe(false);
    expect(isPendingCleanupState("deleted")).toBe(false);
  });

  it("ignores live and staged uploads", () => {
    const result = summarizeRemainingCleanup(
      [entry("active"), entry("reserved"), entry("staged"), entry("deleted")],
      NOW,
    );

    expect(result).toEqual({ pending: 0, deferred: 0, nextEligibleAt: null });
  });

  it("splits eligible and deferred rows and keeps the earliest eligibility", () => {
    const later = new Date(NOW + 120_000).toISOString();
    const earlier = new Date(NOW + 60_000).toISOString();

    const result = summarizeRemainingCleanup(
      [
        entry("delete_pending"),
        entry("deleting"),
        entry("delete_pending", later),
        entry("delete_pending", earlier),
      ],
      NOW,
    );

    expect(result).toEqual({
      pending: 2,
      deferred: 2,
      nextEligibleAt: earlier,
    });
  });

  it("treats an unparseable eligibility time as eligible rather than waiting forever", () => {
    const result = summarizeRemainingCleanup([entry("delete_pending", "not-a-date")], NOW);

    expect(result).toEqual({ pending: 1, deferred: 0, nextEligibleAt: null });
  });
});
