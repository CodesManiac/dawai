import "server-only";

import type { z } from "zod";

import "server-only";

import {
  type AiFinishReason,
  type AiProvider,
  type AiProviderMetadata,
  type AiProviderObjectResult,
  type AiProviderRequest,
  type AiProviderStreamCompletion,
  type AiProviderTextResult,
  type AiStreamResult,
  type AiUsage,
  EMPTY_AI_USAGE,
} from "@/server/ai/provider";
import { AiError } from "@/server/ai/errors";
import {
  createGateway,
  generateText,
  streamText,
  Output,
  APICallError,
  NoObjectGeneratedError,
  NoOutputGeneratedError,
  StreamProviderError,
  TypeValidationError,
  type LanguageModelUsage,
} from "ai";

/**
 * Vercel AI SDK / AI Gateway adapter.
 *
 * This is the only module that may import vendor AI SDK code. It enforces the
 * Task 005 Phase B boundary: one approved provider, ZDR and no-training request
 * options, no tools, no fallback, no retries, bounded output, timeout, and safe
 * error mapping. It never logs prompts, source text, credentials, or raw
 * provider payloads.
 */
export interface GatewayAiProviderOptions {
  apiKey: string;
  baseURL?: string;
  teamIdOrSlug?: string;
  fetch?: typeof globalThis.fetch;
}

interface GatewayProviderMetadataShape {
  generationId?: unknown;
  enabledZeroDataRetention?: unknown;
  promptTrainingDisallowed?: unknown;
  routing?: unknown;
}

function gatewayOptions(request: AiProviderRequest) {
  return {
    gateway: {
      zeroDataRetention: true,
      disallowPromptTraining: true,
      only: [request.provider],
    },
  } as const;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function usageFromLanguageModel(usage: LanguageModelUsage | undefined): AiUsage {
  if (!usage) {
    return EMPTY_AI_USAGE;
  }

  const details = usage as LanguageModelUsage & {
    inputTokenDetails?: {
      cacheReadTokens?: number;
      cacheWriteTokens?: number;
    };
    outputTokenDetails?: {
      reasoningTokens?: number;
    };
  };

  return {
    inputTokens: asNumber(details.inputTokens),
    outputTokens: asNumber(details.outputTokens),
    totalTokens: asNumber(details.totalTokens),
    cacheReadTokens: asNumber(details.inputTokenDetails?.cacheReadTokens),
    cacheWriteTokens: asNumber(details.inputTokenDetails?.cacheWriteTokens),
    reasoningTokens: asNumber(details.outputTokenDetails?.reasoningTokens),
  };
}

function readGatewayMetadata(providerMetadata: unknown): GatewayProviderMetadataShape | null {
  if (
    typeof providerMetadata !== "object" ||
    providerMetadata === null ||
    !("gateway" in providerMetadata)
  ) {
    return null;
  }

  const gateway = (providerMetadata as { gateway?: unknown }).gateway;
  return typeof gateway === "object" && gateway !== null
    ? (gateway as GatewayProviderMetadataShape)
    : null;
}

function privacyFromMetadata(providerMetadata: unknown): {
  zeroDataRetentionEnabled: boolean | null;
  promptTrainingDisallowed: boolean | null;
  generationId: string | null;
} {
  const gateway = readGatewayMetadata(providerMetadata);

  return {
    generationId:
      typeof gateway?.generationId === "string" && gateway.generationId.length > 0
        ? gateway.generationId
        : null,
    zeroDataRetentionEnabled:
      typeof gateway?.enabledZeroDataRetention === "boolean"
        ? gateway.enabledZeroDataRetention
        : null,
    // Gateway exposes no universal response flag for prompt training. The request
    // option is required; if the provider reports a contradictory false, fail.
    promptTrainingDisallowed:
      typeof gateway?.promptTrainingDisallowed === "boolean"
        ? gateway.promptTrainingDisallowed
        : null,
  };
}

function finishReason(reason: string | undefined): AiFinishReason {
  switch (reason) {
    case "stop":
    case "length":
    case "content-filter":
    case "tool-calls":
    case "error":
    case "interrupted":
    case "other":
    case "unknown":
      return reason;
    default:
      return "unknown";
  }
}

type GatewayStepLike = {
  model?: { provider?: string; modelId?: string };
  finishReason?: string;
  providerMetadata?: unknown;
};

function metadataFromResult(args: {
  request: AiProviderRequest;
  step: GatewayStepLike | undefined;
  usage: LanguageModelUsage | undefined;
  startedAt: number;
}): AiProviderMetadata {
  const privacy = privacyFromMetadata(args.step?.providerMetadata);
  const stepProvider = args.step?.model?.provider;
  const stepModel = args.step?.model?.modelId;

  return {
    providerId: typeof stepProvider === "string" ? stepProvider : null,
    modelId: typeof stepModel === "string" ? stepModel : null,
    gatewayGenerationId: privacy.generationId,
    finishReason: finishReason(args.step?.finishReason),
    usage: usageFromLanguageModel(args.usage),
    zeroDataRetentionEnabled: privacy.zeroDataRetentionEnabled,
    promptTrainingDisallowed: privacy.promptTrainingDisallowed,
    latencyMs: Math.max(0, Date.now() - args.startedAt),
  };
}

function mapGatewayError(error: unknown, signal?: AbortSignal): AiError {
  if (error instanceof AiError) {
    return error;
  }

  if (isAbortError(error) || signal?.aborted) {
    return new AiError("cancelled", { chargeState: "uncertain" });
  }

  if (NoObjectGeneratedError.isInstance(error)) {
    return new AiError("invalid_output", { chargeState: "uncertain" });
  }

  if (TypeValidationError.isInstance(error) || NoOutputGeneratedError.isInstance(error)) {
    return new AiError("invalid_output", { chargeState: "uncertain" });
  }

  if (StreamProviderError.isInstance(error)) {
    const status = error.statusCode;
    if (status === 401)
      return new AiError("provider_authentication", { chargeState: "not_charged" });
    if (status === 403) return new AiError("provider_forbidden", { chargeState: "not_charged" });
    if (status === 404) return new AiError("provider_not_found", { chargeState: "not_charged" });
    if (status === 429) return new AiError("provider_rate_limited", { chargeState: "not_charged" });
    if (status === 400 || status === 422) {
      return new AiError("provider_invalid_request", { chargeState: "not_charged" });
    }
    return new AiError("provider_stream_error", { chargeState: "uncertain" });
  }

  if (APICallError.isInstance(error)) {
    const status = error.statusCode;

    if (status === 401)
      return new AiError("provider_authentication", { chargeState: "not_charged" });
    if (status === 403) return new AiError("provider_forbidden", { chargeState: "not_charged" });
    if (status === 404) return new AiError("provider_not_found", { chargeState: "not_charged" });
    if (status === 429) return new AiError("provider_rate_limited", { chargeState: "not_charged" });
    if (status === 408) return new AiError("provider_timeout", { chargeState: "uncertain" });
    if (status === 400 || status === 422) {
      return new AiError("provider_invalid_request", { chargeState: "not_charged" });
    }

    if (typeof status === "number" && status >= 500) {
      return new AiError("provider_unavailable", { chargeState: "uncertain" });
    }

    if (error.isRetryable) {
      return new AiError("provider_unavailable", { chargeState: "uncertain" });
    }

    return new AiError("unknown", { chargeState: "uncertain" });
  }

  return new AiError("unknown", { chargeState: "uncertain" });
}

function createAbortError(): AiError {
  return new AiError("cancelled", { chargeState: "uncertain" });
}

export function createGatewayAiProvider(options: GatewayAiProviderOptions): AiProvider {
  const gateway = createGateway({
    apiKey: options.apiKey,
    ...(options.baseURL ? { baseURL: options.baseURL } : {}),
    ...(options.teamIdOrSlug ? { teamIdOrSlug: options.teamIdOrSlug } : {}),
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });

  return {
    id: "gateway",
    kind: "live",

    async generateText(request): Promise<AiProviderTextResult> {
      const startedAt = Date.now();

      try {
        if (request.signal?.aborted) {
          throw createAbortError();
        }

        const result = await generateText({
          model: gateway(request.model),
          messages: request.messages.map((message) => ({ ...message })),
          maxOutputTokens: request.maxOutputTokens,
          maxRetries: 0,
          abortSignal: request.signal,
          timeout: { totalMs: request.timeoutMs },
          ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
          providerOptions: gatewayOptions(request),
        });

        if (result.text.length > request.maxOutputCharacters) {
          throw new AiError("output_too_large", { chargeState: "uncertain" });
        }

        const step = result.steps.at(-1);

        return {
          text: result.text,
          metadata: metadataFromResult({
            request,
            step,
            usage: result.totalUsage ?? result.usage,
            startedAt,
          }),
        };
      } catch (error) {
        throw mapGatewayError(error, request.signal);
      }
    },

    async generateObject<T>(
      request: AiProviderRequest & {
        schema: z.ZodType<T>;
        schemaName: string;
        schemaDescription?: string;
      },
    ): Promise<AiProviderObjectResult<T>> {
      const startedAt = Date.now();

      try {
        if (request.signal?.aborted) {
          throw createAbortError();
        }

        const result = await generateText({
          model: gateway(request.model),
          messages: request.messages.map((message) => ({ ...message })),
          maxOutputTokens: request.maxOutputTokens,
          maxRetries: 0,
          abortSignal: request.signal,
          timeout: { totalMs: request.timeoutMs },
          ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
          providerOptions: gatewayOptions(request),
          output: Output.object({
            schema: request.schema,
            name: request.schemaName,
            ...(request.schemaDescription ? { description: request.schemaDescription } : {}),
          }),
        });

        const rawText = result.text;

        if (rawText.length > request.maxOutputCharacters) {
          throw new AiError("output_too_large", { chargeState: "uncertain" });
        }

        const step = result.steps.at(-1);

        return {
          object: result.output as T,
          rawText,
          metadata: metadataFromResult({
            request,
            step,
            usage: result.totalUsage ?? result.usage,
            startedAt,
          }),
        };
      } catch (error) {
        throw mapGatewayError(error, request.signal);
      }
    },

    streamText(request): AiStreamResult {
      const startedAt = Date.now();
      const controller = new AbortController();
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

      if (request.signal?.aborted) {
        cancelled = true;
        controller.abort();
      } else {
        request.signal?.addEventListener(
          "abort",
          () => {
            cancelled = true;
            controller.abort();
          },
          { once: true },
        );
      }

      let result: ReturnType<typeof streamText>;

      try {
        result = streamText({
          model: gateway(request.model),
          messages: request.messages.map((message) => ({ ...message })),
          maxOutputTokens: request.maxOutputTokens,
          maxRetries: 0,
          abortSignal: controller.signal,
          timeout: { totalMs: request.timeoutMs },
          ...(request.temperature === undefined ? {} : { temperature: request.temperature }),
          providerOptions: gatewayOptions(request),
        });
      } catch (error) {
        const aiError = mapGatewayError(error, controller.signal);
        finish({
          status: "failed",
          metadata: {
            providerId: null,
            modelId: null,
            gatewayGenerationId: null,
            finishReason: "error",
            usage: EMPTY_AI_USAGE,
            zeroDataRetentionEnabled: null,
            promptTrainingDisallowed: null,
            latencyMs: Math.max(0, Date.now() - startedAt),
          },
          errorCode: aiError.code,
        });

        return {
          textStream: (async function* () {
            throw aiError;
          })(),
          completion,
          cancel() {
            cancelled = true;
            controller.abort();
          },
        };
      }

      const textStream = (async function* (): AsyncGenerator<string> {
        let outputCharacters = 0;
        let lastGenerationId: string | null = null;

        try {
          for await (const part of result.stream) {
            const providerMetadata = "providerMetadata" in part ? part.providerMetadata : undefined;
            const privacy = privacyFromMetadata(providerMetadata);
            if (privacy.generationId) {
              lastGenerationId = privacy.generationId;
            }

            if (part.type === "text-delta") {
              outputCharacters += part.text.length;
              if (outputCharacters > request.maxOutputCharacters) {
                throw new AiError("output_too_large", { chargeState: "uncertain" });
              }
              yield part.text;
            }

            if (part.type === "error") {
              throw part.error;
            }
          }

          const [finalStep, usage] = await Promise.all([result.finalStep, result.totalUsage]);

          const metadata = metadataFromResult({
            request,
            step: finalStep,
            usage,
            startedAt,
          });

          if (!metadata.gatewayGenerationId && lastGenerationId) {
            metadata.gatewayGenerationId = lastGenerationId;
          }

          finish({
            status: "completed",
            metadata,
            errorCode: null,
          });
        } catch (error) {
          const aiError = mapGatewayError(error, controller.signal);
          const status = cancelled || aiError.code === "cancelled" ? "cancelled" : "failed";

          let metadata: AiProviderMetadata = {
            providerId: null,
            modelId: null,
            gatewayGenerationId: lastGenerationId,
            finishReason: status === "cancelled" ? "interrupted" : "error",
            usage: EMPTY_AI_USAGE,
            zeroDataRetentionEnabled: null,
            promptTrainingDisallowed: null,
            latencyMs: Math.max(0, Date.now() - startedAt),
          };

          try {
            const [step, usage] = await Promise.all([result.finalStep, result.totalUsage]);
            metadata = metadataFromResult({ request, step, usage, startedAt });
            if (!metadata.gatewayGenerationId && lastGenerationId) {
              metadata.gatewayGenerationId = lastGenerationId;
            }
          } catch {
            // Best-effort metadata only. Never throw from the completion path.
          }

          finish({
            status,
            metadata,
            errorCode: status === "cancelled" ? "cancelled" : aiError.code,
          });

          throw status === "cancelled"
            ? new AiError("cancelled", { chargeState: "uncertain" })
            : aiError;
        } finally {
          if (!settled) {
            cancelled = true;
            try {
              controller.abort();
            } catch {
              // Best-effort cancellation only.
            }

            let metadata: AiProviderMetadata = {
              providerId: null,
              modelId: null,
              gatewayGenerationId: lastGenerationId,
              finishReason: "interrupted",
              usage: EMPTY_AI_USAGE,
              zeroDataRetentionEnabled: null,
              promptTrainingDisallowed: null,
              latencyMs: Math.max(0, Date.now() - startedAt),
            };

            try {
              const [step, usage] = await Promise.all([result.finalStep, result.totalUsage]);
              metadata = metadataFromResult({ request, step, usage, startedAt });
              if (!metadata.gatewayGenerationId && lastGenerationId) {
                metadata.gatewayGenerationId = lastGenerationId;
              }
            } catch {
              // Best-effort metadata only.
            }

            finish({
              status: "cancelled",
              metadata,
              errorCode: "cancelled",
            });
          }
        }
      })();

      return {
        textStream,
        completion,
        cancel() {
          cancelled = true;
          controller.abort();
        },
      };
    },
  };
}
