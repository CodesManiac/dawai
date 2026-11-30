import type { StorageCleanupEntry, StorageCleanupState } from "@/server/db/types";

/**
 * Only rows that are actually waiting for a verified Storage deletion count as
 * pending cleanup. `reserved`, `staged`, and `active` rows describe live or
 * staged uploads, not work the cleanup worker owes the user.
 */
export const PENDING_CLEANUP_STATES = ["delete_pending", "deleting"] as const;

export type PendingCleanupState = (typeof PENDING_CLEANUP_STATES)[number];

export function isPendingCleanupState(state: StorageCleanupState): state is PendingCleanupState {
  return state === "delete_pending" || state === "deleting";
}

export type RemainingCleanup = {
  /** Rows eligible now (or already leased) and still waiting for verified deletion. */
  pending: number;
  /** Rows whose signed-upload token has not expired yet. */
  deferred: number;
  /** Earliest `delete_not_before` among deferred rows, if any. */
  nextEligibleAt: string | null;
};

/**
 * Summarize the remaining cleanup work from the durable ledger.
 *
 * `nowMs` is injected so the result is deterministic in tests and so callers
 * use the same clock as the claim decision.
 */
export function summarizeRemainingCleanup(
  entries: readonly StorageCleanupEntry[],
  nowMs: number,
): RemainingCleanup {
  let pending = 0;
  let deferred = 0;
  let nextEligibleMs: number | null = null;

  for (const entry of entries) {
    if (!isPendingCleanupState(entry.state)) {
      continue;
    }

    const eligibleAtMs = Date.parse(entry.deleteNotBefore);

    if (Number.isNaN(eligibleAtMs) || eligibleAtMs <= nowMs) {
      pending += 1;
      continue;
    }

    deferred += 1;

    if (nextEligibleMs === null || eligibleAtMs < nextEligibleMs) {
      nextEligibleMs = eligibleAtMs;
    }
  }

  return {
    pending,
    deferred,
    nextEligibleAt: nextEligibleMs === null ? null : new Date(nextEligibleMs).toISOString(),
  };
}
