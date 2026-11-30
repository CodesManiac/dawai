import "server-only";

import { IngestionOperationError } from "@/server/documents/ingestion/errors";

/**
 * A single deadline shared by fetching, extraction, and finalization.
 *
 * The processing lease is issued by PostgreSQL. The server must finish before
 * that lease expires, not just before an independent local timeout.
 */
export class IngestionDeadline {
  private readonly deadlineMs: number;
  private readonly controller = new AbortController();
  private readonly timer: ReturnType<typeof setTimeout>;

  constructor(deadlineIso: string, now: () => number = Date.now) {
    const parsed = Date.parse(deadlineIso);

    if (Number.isNaN(parsed)) {
      throw new IngestionOperationError("invalid_response");
    }

    this.deadlineMs = parsed;
    const remaining = Math.max(0, parsed - now());
    this.timer = setTimeout(() => this.controller.abort(), remaining);
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  get expiresAtMs(): number {
    return this.deadlineMs;
  }

  remainingMs(now: () => number = Date.now): number {
    return Math.max(0, this.deadlineMs - now());
  }

  assertActive(now: () => number = Date.now): void {
    if (this.controller.signal.aborted || this.remainingMs(now) <= 0) {
      throw new IngestionOperationError("deadline_exceeded");
    }
  }

  async run<T>(operation: Promise<T>, now: () => number = Date.now): Promise<T> {
    this.assertActive(now);

    let timeout: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timeout = setTimeout(
        () => reject(new IngestionOperationError("deadline_exceeded")),
        this.remainingMs(now),
      );
    });

    try {
      return await Promise.race([operation, deadline]);
    } finally {
      if (timeout) {
        clearTimeout(timeout);
      }
    }
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.controller.abort();
  }
}
