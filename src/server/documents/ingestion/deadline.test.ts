import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { IngestionDeadline } from "@/server/documents/ingestion/deadline";
import { IngestionOperationError } from "@/server/documents/ingestion/errors";

const START = Date.parse("2026-11-09T12:00:00.000Z");

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("ingestion deadline", () => {
  it("rejects an invalid deadline timestamp", () => {
    expect(() => new IngestionDeadline("not-a-date")).toThrowError(
      expect.objectContaining({ code: "invalid_response" }),
    );
  });

  it("reports the remaining time and expiry", () => {
    const deadline = new IngestionDeadline(new Date(START + 5_000).toISOString(), () => START);

    expect(deadline.expiresAtMs).toBe(START + 5_000);
    expect(deadline.remainingMs(() => START)).toBe(5_000);
    expect(deadline.remainingMs(() => START + 2_000)).toBe(3_000);
    expect(deadline.remainingMs(() => START + 9_000)).toBe(0);
    expect(() => deadline.assertActive(() => START + 4_999)).not.toThrow();
    expect(() => deadline.assertActive(() => START + 5_000)).toThrowError(
      expect.objectContaining({ code: "deadline_exceeded" }),
    );
  });

  it("aborts its signal when the deadline passes", () => {
    const deadline = new IngestionDeadline(new Date(START + 1_000).toISOString(), () => START);

    expect(deadline.signal.aborted).toBe(false);
    vi.advanceTimersByTime(1_000);
    expect(deadline.signal.aborted).toBe(true);
  });

  it("runs an operation that finishes before the deadline", async () => {
    const deadline = new IngestionDeadline(new Date(START + 1_000).toISOString(), () => START);

    await expect(deadline.run(Promise.resolve("done"), () => START)).resolves.toBe("done");
  });

  it("rejects an operation that exceeds the deadline", async () => {
    const deadline = new IngestionDeadline(new Date(START + 1_000).toISOString(), () => START);
    const pending = new Promise<string>(() => {});
    const outcome = deadline
      .run(pending, () => START)
      .then(
        () => null,
        (error: unknown) => error,
      );

    await vi.advanceTimersByTimeAsync(1_000);

    const error = await outcome;
    expect(error).toBeInstanceOf(IngestionOperationError);
    expect(error).toMatchObject({ code: "deadline_exceeded" });
  });

  it("propagates an operation failure unchanged", async () => {
    const deadline = new IngestionDeadline(new Date(START + 1_000).toISOString(), () => START);
    const failure = new IngestionOperationError("extraction_failed");

    await expect(deadline.run(Promise.reject(failure), () => START)).rejects.toBe(failure);
  });

  it("disposes the timer and aborts the signal", () => {
    const deadline = new IngestionDeadline(new Date(START + 1_000).toISOString(), () => START);

    deadline.dispose();

    expect(deadline.signal.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
