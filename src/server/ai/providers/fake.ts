import "server-only";

import type { z } from "zod";

import { AiError } from "@/server/ai/errors";
import {
  EMPTY_AI_USAGE,
  type AiFinishReason,
  type AiProvider,
  type AiProviderMetadata,
  type AiProviderObjectResult,
  type AiProviderRequest,
  type AiProviderStreamCompletion,
  type AiProviderTextResult,
  type AiStreamResult,
  type AiUsage,
} from "@/server/ai/provider";

/**
 * Deterministic fake provider for tests and local development.
 *
 * It performs no network access and has no vendor dependency. It must never be
 * selected as a production fallback; runtime construction requires an explicit
 * non-production opt-in.
 */
export interface FakeAiProviderOptions {
  text?: string;
  object?: unknown;
  streamChunks?: readonly string[];
  usage?: Partial<AiUsage>;
  finishReason?: AiFinishReason;
  error?: AiError;
  streamError?: AiError;
  streamFailureAfterChunks?: number;
  generationId?: string | null;
  providerId?: string | null;
  modelId?: string | null;
  zeroDataRetentionEnabled?: boolean | null;
  promptTrainingDisallowed?: boolean | null;
  chunkDelayMs?: number;
  onRequest?: (request: AiProviderRequest) => void;
}

function usageFrom(options: FakeAiProviderOptions): AiUsage {
  return {
    ...EMPTY_AI_USAGE,
    inputTokens: 10,
    outputTokens: 20,
    totalTokens: 30,
    ...options.usage,
  };
}

function metadata(
  request: AiProviderRequest,
  options: FakeAiProviderOptions,
  startedAt: number,
): AiProviderMetadata {
  return {
    providerId: options.providerId === undefined ? request.provider : options.providerId,
    modelId: options.modelId === undefined ? request.model : options.modelId,
    gatewayGenerationId:
      options.generationId === undefined ? "fake-generation" : options.generationId,
    finishReason: options.finishReason ?? "stop",
    usage: usageFrom(options),
    zeroDataRetentionEnabled:
      options.zeroDataRetentionEnabled === undefined ? true : options.zeroDataRetentionEnabled,
    promptTrainingDisallowed:
      options.promptTrainingDisallowed === undefined ? true : options.promptTrainingDisallowed,
    latencyMs: Math.max(0, Date.now() - startedAt),
  };
}

function assertNotAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new AiError("cancelled", { chargeState: "uncertain" });
  }
}

function delay(ms: number, signal: AbortSignal | undefined): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new AiError("cancelled", { chargeState: "uncertain" }));
      return;
    }

    const timer = setTimeout(resolve, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new AiError("cancelled", { chargeState: "uncertain" }));
    };

    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export function createFakeAiProvider(options: FakeAiProviderOptions = {}): AiProvider {
  const defaultText = options.text ?? "Synthetic lesson response.";
  const chunks = options.streamChunks ?? [defaultText];

  return {
    id: "fake",
    kind: "fake",

    async generateText(request): Promise<AiProviderTextResult> {
      options.onRequest?.(request);
      assertNotAborted(request.signal);

      if (options.error) {
        throw options.error;
      }

      const text = defaultText;

      if (text.length > request.maxOutputCharacters) {
        throw new AiError("output_too_large", { chargeState: "uncertain" });
      }

      return {
        text,
        metadata: metadata(request, options, Date.now()),
      };
    },

    async generateObject<T>(
      request: AiProviderRequest & {
        schema: z.ZodType<T>;
        schemaName: string;
        schemaDescription?: string;
      },
    ): Promise<AiProviderObjectResult<T>> {
      options.onRequest?.(request);
      assertNotAborted(request.signal);

      if (options.error) {
        throw options.error;
      }

      if (options.object === undefined) {
        throw new AiError("invalid_output", { chargeState: "not_charged" });
      }

      const parsed = request.schema.safeParse(options.object);

      if (!parsed.success) {
        throw new AiError("invalid_output", { chargeState: "not_charged" });
      }

      const rawText = JSON.stringify(parsed.data);

      if (rawText.length > request.maxOutputCharacters) {
        throw new AiError("output_too_large", { chargeState: "uncertain" });
      }

      return {
        object: parsed.data,
        rawText,
        metadata: metadata(request, options, Date.now()),
      };
    },

    streamText(request): AiStreamResult {
      options.onRequest?.(request);

      const startedAt = Date.now();
      let cancelled = false;
      let settled = false;
      let resolveCompletion!: (value: AiProviderStreamCompletion) => void;

      const completion = new Promise<AiProviderStreamCompletion>((resolve) => {
        resolveCompletion = resolve;
      });

      const finish = (value: AiProviderStreamCompletion): void => {
        if (!settled) {
          settled = true;
          resolveCompletion(value);
        }
      };

      const textStream = (async function* (): AsyncGenerator<string> {
        let characters = 0;

        try {
          if (options.error) {
            throw options.error;
          }

          for (const [index, chunk] of chunks.entries()) {
            if (cancelled || request.signal?.aborted) {
              throw new AiError("cancelled", { chargeState: "uncertain" });
            }

            if (options.streamError && index >= (options.streamFailureAfterChunks ?? 0)) {
              throw options.streamError;
            }

            await delay(options.chunkDelayMs ?? 0, request.signal);

            if (cancelled || request.signal?.aborted) {
              throw new AiError("cancelled", { chargeState: "uncertain" });
            }

            characters += chunk.length;

            if (characters > request.maxOutputCharacters) {
              throw new AiError("output_too_large", {
                chargeState: "uncertain",
              });
            }

            yield chunk;
          }

          finish({
            status: "completed",
            metadata: metadata(request, options, startedAt),
            errorCode: null,
          });
        } catch (error) {
          const aiError =
            error instanceof AiError
              ? error
              : new AiError("provider_stream_error", {
                  chargeState: "uncertain",
                });
          const status = cancelled ? "cancelled" : "failed";

          finish({
            status,
            metadata: {
              ...metadata(request, options, startedAt),
              finishReason: "interrupted",
            },
            errorCode: status === "cancelled" ? "cancelled" : aiError.code,
          });

          throw aiError;
        }
      })();

      return {
        textStream,
        completion,
        cancel() {
          cancelled = true;
        },
      };
    },
  };
}
