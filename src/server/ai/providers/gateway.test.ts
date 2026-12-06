import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  class MockAPICallError extends Error {
    statusCode?: number;
    isRetryable: boolean;
    constructor(message: string, statusCode?: number, isRetryable = false) {
      super(message);
      this.name = "AI_APICallError";
      this.statusCode = statusCode;
      this.isRetryable = isRetryable;
    }
    static isInstance(error: unknown): error is MockAPICallError {
      return error instanceof MockAPICallError;
    }
  }

  class MockNoObjectGeneratedError extends Error {
    static isInstance(error: unknown): error is MockNoObjectGeneratedError {
      return error instanceof MockNoObjectGeneratedError;
    }
  }

  class MockTypeValidationError extends Error {
    static isInstance(error: unknown): error is MockTypeValidationError {
      return error instanceof MockTypeValidationError;
    }
  }

  class MockNoOutputGeneratedError extends Error {
    static isInstance(error: unknown): error is MockNoOutputGeneratedError {
      return error instanceof MockNoOutputGeneratedError;
    }
  }

  class MockStreamProviderError extends Error {
    statusCode?: number;
    constructor(message: string, statusCode?: number) {
      super(message);
      this.name = "StreamProviderError";
      this.statusCode = statusCode;
    }
    static isInstance(error: unknown): error is MockStreamProviderError {
      return error instanceof MockStreamProviderError;
    }
  }

  return {
    createGateway: vi.fn(),
    generateText: vi.fn(),
    streamText: vi.fn(),
    outputObject: vi.fn((value: unknown) => ({ kind: "object", value })),
    MockAPICallError,
    MockNoObjectGeneratedError,
    MockTypeValidationError,
    MockNoOutputGeneratedError,
    MockStreamProviderError,
    gatewayModel: vi.fn((model: string) => ({ model })),
  };
});

vi.mock("ai", () => ({
  createGateway: mocks.createGateway,
  generateText: mocks.generateText,
  streamText: mocks.streamText,
  Output: { object: mocks.outputObject },
  APICallError: mocks.MockAPICallError,
  NoObjectGeneratedError: mocks.MockNoObjectGeneratedError,
  TypeValidationError: mocks.MockTypeValidationError,
  NoOutputGeneratedError: mocks.MockNoOutputGeneratedError,
  StreamProviderError: mocks.MockStreamProviderError,
}));

import { createGatewayAiProvider } from "@/server/ai/providers/gateway";

describe("Gateway AI provider", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.createGateway.mockReturnValue(mocks.gatewayModel);
  });

  it("sends required privacy, routing, timeout, and retry options", async () => {
    mocks.generateText.mockResolvedValue({
      text: "ok",
      totalUsage: {
        inputTokens: 10,
        outputTokens: 5,
        totalTokens: 15,
        inputTokenDetails: { cacheReadTokens: 0, cacheWriteTokens: 0 },
        outputTokenDetails: { reasoningTokens: 0 },
      },
      usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
      steps: [
        {
          model: { provider: "anthropic", modelId: "anthropic/claude-haiku-5.5" },
          finishReason: "stop",
          providerMetadata: {
            gateway: {
              generationId: "gen_1",
              enabledZeroDataRetention: true,
            },
          },
        },
      ],
    });

    const provider = createGatewayAiProvider({ apiKey: "test-key" });
    const result = await provider.generateText({
      model: "anthropic/claude-haiku-5.5",
      provider: "anthropic",
      messages: [{ role: "user", content: "hello" }],
      maxOutputTokens: 123,
      maxOutputCharacters: 1000,
      timeoutMs: 4567,
    });

    expect(mocks.createGateway).toHaveBeenCalledWith({ apiKey: "test-key" });
    expect(mocks.generateText).toHaveBeenCalledTimes(1);

    const call = mocks.generateText.mock.calls[0][0];
    expect(call.maxRetries).toBe(0);
    expect(call.maxOutputTokens).toBe(123);
    expect(call.timeout).toEqual({ totalMs: 4567 });
    expect(call.providerOptions).toEqual({
      gateway: {
        zeroDataRetention: true,
        disallowPromptTraining: true,
        only: ["anthropic"],
      },
    });
    expect(call.tools).toBeUndefined();
    expect(result.metadata.zeroDataRetentionEnabled).toBe(true);
    expect(result.metadata.gatewayGenerationId).toBe("gen_1");
  });

  it("maps missing usage without treating it as zero", async () => {
    mocks.generateText.mockResolvedValue({
      text: "ok",
      totalUsage: { inputTokens: undefined, outputTokens: undefined, totalTokens: undefined },
      usage: { inputTokens: undefined, outputTokens: undefined, totalTokens: undefined },
      steps: [
        {
          model: { provider: "anthropic", modelId: "anthropic/claude-haiku-5.5" },
          finishReason: "stop",
          providerMetadata: { gateway: { generationId: "gen_2", enabledZeroDataRetention: true } },
        },
      ],
    });

    const provider = createGatewayAiProvider({ apiKey: "test-key" });
    const result = await provider.generateText({
      model: "anthropic/claude-haiku-5.5",
      provider: "anthropic",
      messages: [{ role: "user", content: "hello" }],
      maxOutputTokens: 10,
      maxOutputCharacters: 100,
      timeoutMs: 1000,
    });

    expect(result.metadata.usage.inputTokens).toBeNull();
    expect(result.metadata.usage.outputTokens).toBeNull();
  });

  it("maps provider 429 to a safe rate-limit error", async () => {
    mocks.generateText.mockRejectedValue(new mocks.MockAPICallError("rate limited", 429, true));

    const provider = createGatewayAiProvider({ apiKey: "test-key" });

    await expect(
      provider.generateText({
        model: "anthropic/claude-haiku-5.5",
        provider: "anthropic",
        messages: [{ role: "user", content: "SECRET_PROMPT" }],
        maxOutputTokens: 10,
        maxOutputCharacters: 100,
        timeoutMs: 1000,
      }),
    ).rejects.toMatchObject({ code: "provider_rate_limited", chargeState: "not_charged" });
  });

  it("does not expose raw provider messages", async () => {
    mocks.generateText.mockRejectedValue(
      new mocks.MockAPICallError("leak SECRET_PROMPT and sk-secret", 500, true),
    );

    const provider = createGatewayAiProvider({ apiKey: "test-key" });

    await expect(
      provider.generateText({
        model: "anthropic/claude-haiku-5.5",
        provider: "anthropic",
        messages: [{ role: "user", content: "hello" }],
        maxOutputTokens: 10,
        maxOutputCharacters: 100,
        timeoutMs: 1000,
      }),
    ).rejects.toSatisfy((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      return !message.includes("SECRET_PROMPT") && !message.includes("sk-secret");
    });
  });

  it("enforces output character bounds", async () => {
    mocks.generateText.mockResolvedValue({
      text: "too long",
      totalUsage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
      usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
      steps: [
        {
          model: { provider: "anthropic", modelId: "anthropic/claude-haiku-5.5" },
          finishReason: "stop",
          providerMetadata: { gateway: { generationId: "gen_3", enabledZeroDataRetention: true } },
        },
      ],
    });

    const provider = createGatewayAiProvider({ apiKey: "test-key" });

    await expect(
      provider.generateText({
        model: "anthropic/claude-haiku-5.5",
        provider: "anthropic",
        messages: [{ role: "user", content: "hello" }],
        maxOutputTokens: 10,
        maxOutputCharacters: 3,
        timeoutMs: 1000,
      }),
    ).rejects.toMatchObject({ code: "output_too_large" });
  });

  it("streams text and resolves completion metadata", async () => {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue({
          type: "text-delta",
          text: "he",
          providerMetadata: {
            gateway: { generationId: "gen_stream", enabledZeroDataRetention: true },
          },
        });
        controller.enqueue({
          type: "text-delta",
          text: "llo",
          providerMetadata: {
            gateway: { generationId: "gen_stream", enabledZeroDataRetention: true },
          },
        });
        controller.close();
      },
    });

    mocks.streamText.mockReturnValue({
      stream: (async function* () {
        for await (const chunk of stream as unknown as AsyncIterable<unknown>) yield chunk;
      })(),
      finalStep: Promise.resolve({
        model: { provider: "anthropic", modelId: "anthropic/claude-haiku-5.5" },
        finishReason: "stop",
        providerMetadata: {
          gateway: { generationId: "gen_stream", enabledZeroDataRetention: true },
        },
      }),
      totalUsage: Promise.resolve({
        inputTokens: 2,
        outputTokens: 2,
        totalTokens: 4,
        inputTokenDetails: { cacheReadTokens: 0, cacheWriteTokens: 0 },
        outputTokenDetails: { reasoningTokens: 0 },
      }),
    });

    const provider = createGatewayAiProvider({ apiKey: "test-key" });
    const result = provider.streamText({
      model: "anthropic/claude-haiku-5.5",
      provider: "anthropic",
      messages: [{ role: "user", content: "hello" }],
      maxOutputTokens: 10,
      maxOutputCharacters: 100,
      timeoutMs: 1000,
    });

    const chunks: string[] = [];
    for await (const chunk of result.textStream) chunks.push(chunk);
    const completion = await result.completion;

    expect(chunks.join("")).toBe("hello");
    expect(completion.status).toBe("completed");
    expect(completion.metadata.gatewayGenerationId).toBe("gen_stream");
  });
});
