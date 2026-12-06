import { describe, expect, it } from "vitest";
import { z } from "zod";

import { defineAiModelPolicy } from "@/server/ai/policies";
import {
  assertCompleteUsage,
  assertOutputWithinBounds,
  createRequestFingerprint,
  estimateInputTokens,
  reserveCostMicros,
} from "@/server/ai/usage";

const policy = defineAiModelPolicy({
  id: "lesson.synthesis",
  version: "1.0.0",
  model: "anthropic/claude-haiku-5.5",
  provider: "anthropic",
  modes: ["text"],
  maxInputTokens: 4000,
  maxOutputTokens: 800,
  maxOutputCharacters: 8000,
  maxCostMicros: 5000,
  timeoutMs: 30_000,
  leaseMs: 45_000,
  pricing: {
    inputMicrosPerMillionTokens: 1_000_000,
    outputMicrosPerMillionTokens: 2_000_000,
    cacheReadMicrosPerMillionTokens: 0,
    cacheWriteMicrosPerMillionTokens: 0,
  },
  privacy: {
    zeroDataRetention: true,
    disallowPromptTraining: true,
  },
});

describe("AI usage helpers", () => {
  it("estimates input tokens conservatively", () => {
    const tokens = estimateInputTokens([{ role: "user", content: "abcd".repeat(30) }]);
    expect(tokens).toBeGreaterThan(30);
  });

  it("includes schema in token estimate", () => {
    const schema = z.object({ answer: z.string() });
    const withoutSchema = estimateInputTokens([{ role: "user", content: "hello" }]);
    const withSchema = estimateInputTokens([{ role: "user", content: "hello" }], schema);
    expect(withSchema).toBeGreaterThan(withoutSchema);
  });

  it("computes worst-case reservation cost", () => {
    expect(reserveCostMicros(policy, 1000, 500)).toBe(2000);
  });

  it("rejects missing required usage", () => {
    expect(() =>
      assertCompleteUsage({
        inputTokens: null,
        outputTokens: 1,
        totalTokens: null,
        cacheReadTokens: null,
        cacheWriteTokens: null,
        reasoningTokens: null,
      }),
    ).toThrow(expect.objectContaining({ code: "missing_usage" }));
  });

  it("rejects malformed, negative, and unsafe usage values", () => {
    const base = {
      inputTokens: 1,
      outputTokens: 1,
      totalTokens: null,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      reasoningTokens: null,
    };

    const badValues = [
      { inputTokens: -1, outputTokens: 1 },
      { inputTokens: 1, outputTokens: Number.NaN },
      { inputTokens: 1, outputTokens: Number.POSITIVE_INFINITY },
      { inputTokens: 1, outputTokens: 1.5 },
      { inputTokens: 1, outputTokens: Number.MAX_SAFE_INTEGER + 1 },
      { inputTokens: 1, outputTokens: 1, totalTokens: -1 },
      { inputTokens: 1, outputTokens: 1, reasoningTokens: -5 },
    ];

    for (const value of badValues) {
      expect(() => assertCompleteUsage({ ...base, ...value })).toThrow(
        expect.objectContaining({ code: "invalid_usage" }),
      );
    }
  });

  it("enforces output character bounds", () => {
    expect(() => assertOutputWithinBounds("hello", 4)).toThrow(
      expect.objectContaining({ code: "output_too_large" }),
    );
  });

  it("creates keyed fingerprints that do not expose content", () => {
    const fingerprint = createRequestFingerprint({
      secret: "a-very-long-test-secret-that-is-at-least-32-chars",
      keyVersion: "v1",
      operationId: "lesson.generate",
      operationVersion: "1.0.0",
      mode: "text",
      modelPolicyId: policy.id,
      modelPolicyVersion: policy.version,
      maxOutputTokens: 100,
      maxOutputCharacters: 1000,
      timeoutMs: 10_000,
      messages: [{ role: "user", content: "SENTINEL_SOURCE_TEXT" }],
    });

    expect(fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(fingerprint).not.toContain("SENTINEL_SOURCE_TEXT");
  });

  it("rejects ambiguous fingerprint input", () => {
    const base = {
      secret: "a-very-long-test-secret-that-is-at-least-32-chars",
      keyVersion: "v1",
      operationId: "lesson.generate",
      operationVersion: "1.0.0",
      mode: "text",
      modelPolicyId: policy.id,
      modelPolicyVersion: policy.version,
      maxOutputTokens: 100,
      maxOutputCharacters: 1000,
      timeoutMs: 10_000,
      messages: [{ role: "user" as const, content: "hello" }],
    };

    expect(() =>
      createRequestFingerprint({
        ...base,
        messages: [{ role: "user", content: "hello", extra: "x" } as never],
      }),
    ).toThrow(expect.objectContaining({ code: "invalid_request" }));

    expect(() =>
      createRequestFingerprint({
        ...base,
        maxOutputTokens: 1.5,
      }),
    ).toThrow(expect.objectContaining({ code: "invalid_request" }));
  });
});
