import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { AiError } from "@/server/ai/errors";
import { createInMemoryAiGovernor } from "@/server/ai/testing/governance-double";
import { createAiModelPolicyRegistry, defineAiModelPolicy } from "@/server/ai/policies";
import { createFakeAiProvider } from "@/server/ai/providers/fake";
import { createAiInvocationService, AI_SAFETY_ENVELOPE } from "@/server/ai/service";

const actorId = "11111111-1111-4111-8111-111111111111";
const fingerprintSecret = "a-very-long-test-secret-that-is-at-least-32-chars";

const policy = defineAiModelPolicy({
  id: "lesson.generate",
  version: "1.0.0",
  model: "fake/model",
  provider: "fake-provider",
  modes: ["text", "stream", "object"],
  maxInputTokens: 500,
  maxOutputTokens: 100,
  maxOutputCharacters: 200,
  maxCostMicros: 1000,
  timeoutMs: 5_000,
  leaseMs: 10_000,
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

function createService(provider = createFakeAiProvider(), governor = createInMemoryAiGovernor()) {
  return {
    governor,
    provider,
    service: createAiInvocationService({
      provider,
      governor,
      policies: createAiModelPolicyRegistry([policy]),
      fingerprintSecret,
      fingerprintKeyVersion: "v1",
      environment: "test",
    }),
  };
}

describe("AiInvocationService", () => {
  it("requires governance for live providers", () => {
    expect(() =>
      createAiInvocationService({
        provider: { ...createFakeAiProvider(), kind: "live", id: "gateway" },
        // @ts-expect-error intentional missing governor
        governor: undefined,
        policies: createAiModelPolicyRegistry([policy]),
        fingerprintSecret,
        environment: "test",
      }),
    ).toThrow(expect.objectContaining({ code: "governance_required" }));
  });

  it("rejects live providers with a non-durable governor", () => {
    expect(() =>
      createAiInvocationService({
        provider: { ...createFakeAiProvider(), kind: "live", id: "gateway" },
        governor: createInMemoryAiGovernor(),
        policies: createAiModelPolicyRegistry([policy]),
        fingerprintSecret,
        environment: "test",
      }),
    ).toThrow(expect.objectContaining({ code: "governance_required" }));
  });

  it("reserves before calling the provider and prepends the safety envelope", async () => {
    const calls: string[] = [];
    const governor = createInMemoryAiGovernor();
    const originalReserve = governor.reserve.bind(governor);
    governor.reserve = async (request) => {
      calls.push("reserve");
      return originalReserve(request);
    };
    const provider = createFakeAiProvider({
      onRequest: () => calls.push("provider"),
    });
    const { service } = createService(provider, governor);

    const result = await service.generateText({
      actorId,
      idempotencyKey: "idem-0001",
      input: "hello",
      operation: {
        id: "lesson.generate",
        version: "1.0.0",
        modelPolicyId: "lesson.generate",
        mode: "text",
        maxOutputTokens: 50,
        maxOutputCharacters: 200,
        timeoutMs: 1000,
        buildMessages: (input) => [{ role: "user", content: String(input) }],
      },
    });

    expect(calls.indexOf("reserve")).toBeLessThan(calls.indexOf("provider"));
    expect(result.output).toBeTruthy();
  });

  it("injects the safety envelope as the first system message", async () => {
    let seenMessages: unknown;
    const provider = createFakeAiProvider({
      onRequest: (request) => {
        seenMessages = request.messages;
      },
    });
    const { service } = createService(provider);

    await service.generateText({
      actorId,
      idempotencyKey: "idem-envelope",
      input: "hello",
      operation: {
        id: "lesson.generate",
        version: "1.0.0",
        modelPolicyId: "lesson.generate",
        mode: "text",
        maxOutputTokens: 50,
        maxOutputCharacters: 200,
        timeoutMs: 1000,
        buildMessages: () => [{ role: "user", content: "source" }],
      },
    });

    expect(seenMessages).toEqual([
      { role: "system", content: AI_SAFETY_ENVELOPE },
      { role: "user", content: "source" },
    ]);
  });

  it("rejects oversized input before provider call", async () => {
    const onRequest = vi.fn();
    const provider = createFakeAiProvider({ onRequest });
    const { service } = createService(provider);

    await expect(
      service.generateText({
        actorId,
        idempotencyKey: "idem-too-large",
        input: "x",
        operation: {
          id: "lesson.generate",
          version: "1.0.0",
          modelPolicyId: "lesson.generate",
          mode: "text",
          maxOutputTokens: 50,
          maxOutputCharacters: 200,
          timeoutMs: 1000,
          buildMessages: () => [{ role: "user", content: "x".repeat(5000) }],
        },
      }),
    ).rejects.toMatchObject({ code: "input_too_large" });

    expect(onRequest).not.toHaveBeenCalled();
  });

  it("marks uncertain when usage is missing after a successful provider result", async () => {
    const governor = createInMemoryAiGovernor();
    const provider = createFakeAiProvider({
      usage: { inputTokens: null, outputTokens: null },
    });
    const { service } = createService(provider, governor);

    await expect(
      service.generateText({
        actorId,
        idempotencyKey: "idem-missing-usage",
        input: "hello",
        operation: {
          id: "lesson.generate",
          version: "1.0.0",
          modelPolicyId: "lesson.generate",
          mode: "text",
          maxOutputTokens: 50,
          maxOutputCharacters: 200,
          timeoutMs: 1000,
          buildMessages: () => [{ role: "user", content: "hello" }],
        },
      }),
    ).rejects.toMatchObject({ code: "missing_usage" });

    const states = Array.from(governor.operations.values()).map((op) => op.state);
    expect(states).toContain("uncertain");
  });

  it("marks uncertain on provider timeout/abort style errors", async () => {
    const governor = createInMemoryAiGovernor();
    const provider = createFakeAiProvider({
      error: new AiError("provider_timeout", { chargeState: "uncertain" }),
    });
    const { service } = createService(provider, governor);

    await expect(
      service.generateText({
        actorId,
        idempotencyKey: "idem-timeout",
        input: "hello",
        operation: {
          id: "lesson.generate",
          version: "1.0.0",
          modelPolicyId: "lesson.generate",
          mode: "text",
          maxOutputTokens: 50,
          maxOutputCharacters: 200,
          timeoutMs: 1000,
          buildMessages: () => [{ role: "user", content: "hello" }],
        },
      }),
    ).rejects.toMatchObject({ code: "provider_timeout" });

    const states = Array.from(governor.operations.values()).map((op) => op.state);
    expect(states).toContain("uncertain");
  });

  it("releases definitive no-charge provider failures", async () => {
    const governor = createInMemoryAiGovernor();
    const provider = createFakeAiProvider({
      error: new AiError("provider_rate_limited", { chargeState: "not_charged" }),
    });
    const { service } = createService(provider, governor);

    await expect(
      service.generateText({
        actorId,
        idempotencyKey: "idem-429",
        input: "hello",
        operation: {
          id: "lesson.generate",
          version: "1.0.0",
          modelPolicyId: "lesson.generate",
          mode: "text",
          maxOutputTokens: 50,
          maxOutputCharacters: 200,
          timeoutMs: 1000,
          buildMessages: () => [{ role: "user", content: "hello" }],
        },
      }),
    ).rejects.toMatchObject({ code: "provider_rate_limited" });

    const states = Array.from(governor.operations.values()).map((op) => op.state);
    expect(states).toContain("released");
  });

  it("fails when required privacy metadata is missing", async () => {
    const governor = createInMemoryAiGovernor();
    const provider = createFakeAiProvider({ zeroDataRetentionEnabled: null });
    const { service } = createService(provider, governor);

    await expect(
      service.generateText({
        actorId,
        idempotencyKey: "idem-privacy-missing",
        input: "hello",
        operation: {
          id: "lesson.generate",
          version: "1.0.0",
          modelPolicyId: "lesson.generate",
          mode: "text",
          maxOutputTokens: 50,
          maxOutputCharacters: 200,
          timeoutMs: 1000,
          buildMessages: () => [{ role: "user", content: "hello" }],
        },
      }),
    ).rejects.toMatchObject({ code: "privacy_unverified" });

    const states = Array.from(governor.operations.values()).map((op) => op.state);
    expect(states).toContain("uncertain");
  });

  it("validates structured output strictly", async () => {
    const provider = createFakeAiProvider({ object: { answer: 123 } });
    const { service } = createService(provider);

    await expect(
      service.generateObject({
        actorId,
        idempotencyKey: "idem-object",
        input: "hello",
        operation: {
          id: "lesson.generate",
          version: "1.0.0",
          modelPolicyId: "lesson.generate",
          mode: "object",
          maxOutputTokens: 50,
          maxOutputCharacters: 200,
          timeoutMs: 1000,
          schemaName: "lesson_answer",
          outputSchema: z.object({ answer: z.string() }),
          buildMessages: () => [{ role: "user", content: "hello" }],
        },
      }),
    ).rejects.toMatchObject({ code: "invalid_output" });
  });

  it("handles stream cancellation and settles as uncertain/cancelled without rejection", async () => {
    const governor = createInMemoryAiGovernor();
    const provider = createFakeAiProvider({ streamChunks: ["a", "b", "c"], chunkDelayMs: 5 });
    const { service } = createService(provider, governor);

    const stream = await service.streamText({
      actorId,
      idempotencyKey: "idem-stream-cancel",
      input: "hello",
      operation: {
        id: "lesson.generate",
        version: "1.0.0",
        modelPolicyId: "lesson.generate",
        mode: "stream",
        maxOutputTokens: 50,
        maxOutputCharacters: 200,
        timeoutMs: 1000,
        buildMessages: () => [{ role: "user", content: "hello" }],
      },
    });

    const iterator = stream.textStream[Symbol.asyncIterator]();
    await iterator.next();
    stream.cancel();

    let threw: unknown = null;
    try {
      for (;;) {
        const next = await iterator.next();
        if (next.done) break;
      }
    } catch (error) {
      threw = error;
    }

    if (threw) {
      expect(threw).toMatchObject({ code: "cancelled" });
    }

    const completion = await stream.completion;
    expect(["cancelled", "failed"]).toContain(completion.status);
    expect(completion.status).not.toBe("completed");
  });

  it("does not expose sentinel content in thrown errors", async () => {
    const sentinel = "SENTINEL_DO_NOT_LEAK_123";
    const provider = createFakeAiProvider({
      error: new AiError("provider_unavailable", { chargeState: "uncertain" }),
    });
    const { service } = createService(provider);

    try {
      await service.generateText({
        actorId,
        idempotencyKey: "idem-sentinel",
        input: sentinel,
        operation: {
          id: "lesson.generate",
          version: "1.0.0",
          modelPolicyId: "lesson.generate",
          mode: "text",
          maxOutputTokens: 50,
          maxOutputCharacters: 200,
          timeoutMs: 1000,
          buildMessages: () => [{ role: "user", content: sentinel }],
        },
      });
      throw new Error("expected failure");
    } catch (error) {
      const serialized = JSON.stringify(error, Object.getOwnPropertyNames(error));
      const message = error instanceof Error ? error.message : String(error);
      expect(message).not.toContain(sentinel);
      expect(serialized).not.toContain(sentinel);
    }
  });

  it("fails closed when prompt-training privacy metadata is missing", async () => {
    const governor = createInMemoryAiGovernor();
    const provider = createFakeAiProvider({ promptTrainingDisallowed: null });
    const { service } = createService(provider, governor);

    await expect(
      service.generateText({
        actorId,
        idempotencyKey: "idem-privacy-training-missing",
        input: "hello",
        operation: {
          id: "lesson.generate",
          version: "1.0.0",
          modelPolicyId: "lesson.generate",
          mode: "text",
          maxOutputTokens: 50,
          maxOutputCharacters: 200,
          timeoutMs: 1000,
          buildMessages: () => [{ role: "user", content: "hello" }],
        },
      }),
    ).rejects.toMatchObject({ code: "privacy_unverified" });

    expect(Array.from(governor.operations.values()).map((op) => op.state)).toContain("uncertain");
  });

  it("marks an abandoned stream as cancelled and never completed", async () => {
    const governor = createInMemoryAiGovernor();
    const provider = createFakeAiProvider({ streamChunks: ["a", "b", "c"], chunkDelayMs: 5 });
    const { service } = createService(provider, governor);

    const stream = await service.streamText({
      actorId,
      idempotencyKey: "idem-stream-abandon",
      input: "hello",
      operation: {
        id: "lesson.generate",
        version: "1.0.0",
        modelPolicyId: "lesson.generate",
        mode: "stream",
        maxOutputTokens: 50,
        maxOutputCharacters: 200,
        timeoutMs: 1000,
        buildMessages: () => [{ role: "user", content: "hello" }],
      },
    });

    const iterator = stream.textStream[Symbol.asyncIterator]();
    await iterator.next();
    await iterator.return?.();

    const completion = await stream.completion;
    expect(completion.status).not.toBe("completed");
    expect(["cancelled", "failed"]).toContain(completion.status);
  });

  it("settles streams that are never consumed", async () => {
    const governor = createInMemoryAiGovernor();
    const provider = createFakeAiProvider({ streamChunks: ["a", "b"], chunkDelayMs: 1 });
    const { service } = createService(provider, governor);

    const stream = await service.streamText({
      actorId,
      idempotencyKey: "idem-stream-never-consumed",
      input: "hello",
      operation: {
        id: "lesson.generate",
        version: "1.0.0",
        modelPolicyId: "lesson.generate",
        mode: "stream",
        maxOutputTokens: 50,
        maxOutputCharacters: 200,
        timeoutMs: 1000,
        buildMessages: () => [{ role: "user", content: "hello" }],
      },
    });

    const completion = await stream.completion;
    expect(["completed", "cancelled", "failed"]).toContain(completion.status);
    const states = Array.from(governor.operations.values()).map((op) => op.state);
    expect(states.some((state) => state !== "reserved" && state !== "running")).toBe(true);
  });

  it("rejects oversized stream chunks without silent truncation", async () => {
    const provider = createFakeAiProvider({ streamChunks: ["abcd"], chunkDelayMs: 1 });
    const { service, governor } = createService(provider, createInMemoryAiGovernor());

    const stream = await service.streamText({
      actorId,
      idempotencyKey: "idem-stream-oversized",
      input: "hello",
      operation: {
        id: "lesson.generate",
        version: "1.0.0",
        modelPolicyId: "lesson.generate",
        mode: "stream",
        maxOutputTokens: 50,
        maxOutputCharacters: 2,
        timeoutMs: 1000,
        buildMessages: () => [{ role: "user", content: "hello" }],
      },
    });

    await expect(async () => {
      for await (const _chunk of stream.textStream) {
        void _chunk;
      }
    }).rejects.toMatchObject({ code: "output_too_large" });

    const completion = await stream.completion;
    expect(completion.status).toBe("failed");
    const states = Array.from(governor.operations.values()).map((op) => op.state);
    expect(states).toContain("uncertain");
  });

  it("unblocks a blocked producer when an absent consumer times out", async () => {
    let cancelled = false;
    const provider = {
      ...createFakeAiProvider(),
      id: "fake-provider",
      kind: "fake" as const,
      generateText: vi.fn(),
      generateObject: vi.fn(),
      streamText: vi.fn(() => ({
        textStream: (async function* () {
          for (const chunk of ["a", "b", "c", "d", "e", "f"]) {
            if (cancelled) return;
            yield chunk;
            await new Promise((r) => setTimeout(r, 5));
          }
        })(),
        completion: new Promise((resolve) => {
          setTimeout(
            () =>
              resolve({
                metadata: {
                  providerId: "fake-provider",
                  modelId: "fake/model",
                  gatewayGenerationId: null,
                  usage: {
                    inputTokens: 1,
                    outputTokens: 1,
                    totalTokens: 2,
                    cacheReadTokens: 0,
                    cacheWriteTokens: 0,
                    reasoningTokens: 0,
                  },
                  costMicros: null,
                  latencyMs: 1,
                  finishReason: "stop" as const,
                  promptTrainingDisallowed: true,
                  zeroDataRetention: true,
                },
                status: cancelled ? "cancelled" : "completed",
                errorCode: cancelled ? "cancelled" : null,
              }),
            300,
          );
        }),
        cancel() {
          cancelled = true;
        },
      })),
    };
    const { service, governor } = createService(
      provider as unknown as Parameters<typeof createService>[0],
      createInMemoryAiGovernor(),
    );

    const stream = await service.streamText({
      actorId,
      idempotencyKey: "idem-stream-absent-timeout",
      input: "hello",
      operation: {
        id: "lesson.generate",
        version: "1.0.0",
        modelPolicyId: "lesson.generate",
        mode: "stream",
        maxOutputTokens: 50,
        maxOutputCharacters: 2,
        timeoutMs: 30,
        buildMessages: () => [{ role: "user", content: "hello" }],
      },
    });

    const completion = await stream.completion;
    expect(["cancelled", "failed"]).toContain(completion.status);
    const states = Array.from(governor.operations.values()).map((op) => op.state);
    expect(states.length).toBeGreaterThan(0);
  });

  it("blocks live providers even with a durable-looking governor until Phase C", () => {
    const durableLookingGovernor = {
      durable: true,
      reserve: async () => {
        throw new Error("should not be called");
      },
      begin: async () => {
        throw new Error("should not be called");
      },
      settle: async () => {
        throw new Error("should not be called");
      },
      release: async () => {
        throw new Error("should not be called");
      },
      markUncertain: async () => {
        throw new Error("should not be called");
      },
    };

    expect(() =>
      createAiInvocationService({
        provider: { ...createFakeAiProvider(), kind: "live", id: "gateway" },
        governor: durableLookingGovernor,
        policies: createAiModelPolicyRegistry([policy]),
        fingerprintSecret,
        environment: "production",
        liveExecutionEnabled: true,
      }),
    ).toThrow(expect.objectContaining({ code: "live_execution_disabled" }));
  });

  it("cleans up when provider.streamText throws synchronously", async () => {
    const governor = createInMemoryAiGovernor();
    const provider = {
      ...createFakeAiProvider(),
      streamText: () => {
        throw new AiError("provider_unavailable", { chargeState: "uncertain" });
      },
    };
    const { service } = createService(provider, governor);

    await expect(
      service.streamText({
        actorId,
        idempotencyKey: "idem-stream-sync-throw",
        input: "hello",
        operation: {
          id: "lesson.generate",
          version: "1.0.0",
          modelPolicyId: "lesson.generate",
          mode: "stream",
          maxOutputTokens: 50,
          maxOutputCharacters: 200,
          timeoutMs: 1000,
          buildMessages: () => [{ role: "user", content: "hello" }],
        },
      }),
    ).rejects.toMatchObject({ code: "provider_unavailable" });

    const states = Array.from(governor.operations.values()).map((op) => op.state);
    expect(states).toContain("uncertain");
  });

  it("does not call provider when reservation fails", async () => {
    const governor = createInMemoryAiGovernor();
    governor.reserve = async () => {
      throw new AiError("budget_exceeded");
    };
    let called = false;
    const provider = createFakeAiProvider({
      onRequest: () => {
        called = true;
      },
    });
    const { service } = createService(provider, governor);

    await expect(
      service.generateText({
        actorId,
        idempotencyKey: "idem-reserve-fail",
        input: "hello",
        operation: {
          id: "lesson.generate",
          version: "1.0.0",
          modelPolicyId: "lesson.generate",
          mode: "text",
          maxOutputTokens: 50,
          maxOutputCharacters: 200,
          timeoutMs: 1000,
          buildMessages: () => [{ role: "user", content: "hello" }],
        },
      }),
    ).rejects.toMatchObject({ code: "budget_exceeded" });

    expect(called).toBe(false);
  });

  it("applies backpressure to slow consumers and resumes when drained without losing chunks", async () => {
    const governor = createInMemoryAiGovernor();
    let yielded = 0;
    const gateRef: { release: (() => void) | null } = { release: null };
    const gate = new Promise<void>((resolve) => {
      gateRef.release = () => resolve();
    });
    const chunks = Array.from({ length: 20 }, (_, i) => `c${i}-`);
    const provider = {
      ...createFakeAiProvider(),
      streamText() {
        return {
          textStream: (async function* () {
            for (const chunk of chunks) {
              yielded += 1;
              if (yielded === 17) {
                // queue capacity is 16; producer should block before yielding chunk 17 until drain
                await gate;
              }
              yield chunk;
            }
          })(),
          completion: Promise.resolve({
            status: "completed" as const,
            errorCode: null,
            metadata: {
              providerId: "fake-provider",
              modelId: "fake/model",
              gatewayGenerationId: null,
              usage: {
                inputTokens: 1,
                outputTokens: 1,
                totalTokens: 2,
                cacheReadTokens: 0,
                cacheWriteTokens: 0,
                reasoningTokens: 0,
              },
              costMicros: null,
              latencyMs: 1,
              finishReason: "stop" as const,
              promptTrainingDisallowed: true,
              zeroDataRetentionEnabled: true,
            },
          }),
          cancel() {},
        };
      },
    };
    const { service } = createService(
      provider as unknown as Parameters<typeof createService>[0],
      governor,
    );
    const stream = await service.streamText({
      actorId,
      idempotencyKey: "idem-stream-backpressure",
      input: "hello",
      operation: {
        id: "lesson.generate",
        version: "1.0.0",
        modelPolicyId: "lesson.generate",
        mode: "stream",
        maxOutputTokens: 100,
        maxOutputCharacters: 200,
        timeoutMs: 5000,
        buildMessages: () => [{ role: "user", content: "hello" }],
      },
    });

    const iterator = stream.textStream[Symbol.asyncIterator]();
    const first = await iterator.next();
    expect(first.done).toBe(false);
    await new Promise((r) => setTimeout(r, 20));
    // producer should be paused by bounded queue (it reached chunk 17 gate)
    expect(yielded).toBeLessThanOrEqual(17);

    gateRef.release?.();
    const received: string[] = [first.value as string];
    for (;;) {
      const next = await iterator.next();
      if (next.done) break;
      received.push(next.value);
    }

    expect(received.join("")).toBe(chunks.join(""));
    expect(yielded).toBe(chunks.length);
    const completion = await stream.completion;
    expect(completion.status).toBe("completed");
    const states = Array.from(governor.operations.values()).map((op) => op.state);
    expect(states.filter((s) => s === "settled").length).toBe(1);
  });

  it("unblocks a backpressure-blocked producer when cancelled", async () => {
    const governor = createInMemoryAiGovernor();
    let yielded = 0;
    let cancelled = false;
    let resolveCompletion: ((value: unknown) => void) | null = null;
    const provider = {
      ...createFakeAiProvider(),
      streamText(request: { signal?: AbortSignal }) {
        return {
          textStream: (async function* () {
            for (let i = 0; i < 50; i += 1) {
              if (request?.signal?.aborted || cancelled) break;
              yielded += 1;
              yield `x${i}`;
              if (request?.signal?.aborted || cancelled) break;
            }
          })(),
          completion: new Promise((resolve) => {
            resolveCompletion = resolve;
            const done = () =>
              resolve({
                status: "cancelled",
                errorCode: "cancelled",
                metadata: {
                  providerId: "fake-provider",
                  modelId: "fake/model",
                  gatewayGenerationId: null,
                  usage: {
                    inputTokens: null,
                    outputTokens: null,
                    totalTokens: null,
                    cacheReadTokens: null,
                    cacheWriteTokens: null,
                    reasoningTokens: null,
                  },
                  costMicros: null,
                  latencyMs: 1,
                  finishReason: "interrupted",
                  promptTrainingDisallowed: true,
                  zeroDataRetentionEnabled: true,
                },
              });
            request?.signal?.addEventListener("abort", done, { once: true });
            setTimeout(done, 100);
          }),
          cancel() {
            cancelled = true;
            resolveCompletion?.({
              status: "cancelled",
              errorCode: "cancelled",
              metadata: {
                providerId: "fake-provider",
                modelId: "fake/model",
                gatewayGenerationId: null,
                usage: {
                  inputTokens: null,
                  outputTokens: null,
                  totalTokens: null,
                  cacheReadTokens: null,
                  cacheWriteTokens: null,
                  reasoningTokens: null,
                },
                costMicros: null,
                latencyMs: 1,
                finishReason: "interrupted",
                promptTrainingDisallowed: true,
                zeroDataRetention: true,
              },
            });
          },
        };
      },
    };
    const { service } = createService(
      provider as unknown as Parameters<typeof createService>[0],
      governor,
    );
    const stream = await service.streamText({
      actorId,
      idempotencyKey: "idem-stream-backpressure-cancel",
      input: "hello",
      operation: {
        id: "lesson.generate",
        version: "1.0.0",
        modelPolicyId: "lesson.generate",
        mode: "stream",
        maxOutputTokens: 100,
        maxOutputCharacters: 200,
        timeoutMs: 5000,
        buildMessages: () => [{ role: "user", content: "hello" }],
      },
    });

    // Do not consume; producer should fill queue then block on push. Cancel should unblock.
    await new Promise((r) => setTimeout(r, 20));
    stream.cancel();
    const completion = await Promise.race([
      stream.completion,
      new Promise<{ status: string }>((resolve) =>
        setTimeout(() => resolve({ status: "timeout" }), 1500),
      ),
    ]);
    expect(completion.status).not.toBe("timeout");
    expect(["cancelled", "failed"]).toContain(completion.status);
    expect(yielded).toBeGreaterThan(0);
    await new Promise((r) => setTimeout(r, 30));
    const yieldedAfter = yielded;
    await new Promise((r) => setTimeout(r, 30));
    expect(yielded).toBe(yieldedAfter); // producer terminated
    expect(yielded).toBeLessThan(50);
    const states = Array.from(governor.operations.values()).map((op) => op.state);
    expect(
      states.some((s) => ["released", "uncertain", "settled", "cancelled", "failed"].includes(s)),
    ).toBe(true);
  });
});
