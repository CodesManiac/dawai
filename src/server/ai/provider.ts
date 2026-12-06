import type { z } from "zod";

import type { AiErrorCode } from "@/server/ai/errors";

/**
 * Vendor-neutral provider boundary.
 *
 * Everything above this module depends on these types, never on the Vercel AI
 * SDK or a provider SDK. The Gateway adapter is the only module allowed to
 * import vendor code. Never import this module from client components.
 */
export type AiRole = "system" | "user" | "assistant";

export interface AiMessage {
  role: AiRole;
  content: string;
}

export type AiFinishReason =
  | "stop"
  | "length"
  | "content-filter"
  | "tool-calls"
  | "error"
  | "interrupted"
  | "other"
  | "unknown";

/**
 * Usage values are nullable on purpose. A missing provider value is unknown,
 * never zero. The governor must not settle it as a free request.
 */
export interface AiUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  reasoningTokens: number | null;
}

export interface AiProviderMetadata {
  providerId: string | null;
  modelId: string | null;
  gatewayGenerationId: string | null;
  finishReason: AiFinishReason;
  usage: AiUsage;
  zeroDataRetentionEnabled: boolean | null;
  promptTrainingDisallowed: boolean | null;
  latencyMs: number;
}

export interface AiProviderRequest {
  model: string;
  provider: string;
  messages: readonly AiMessage[];
  maxOutputTokens: number;
  maxOutputCharacters: number;
  timeoutMs: number;
  temperature?: number;
  signal?: AbortSignal;
}

export interface AiProviderTextResult {
  text: string;
  metadata: AiProviderMetadata;
}

export interface AiProviderObjectResult<T> {
  object: T;
  rawText: string;
  metadata: AiProviderMetadata;
}

export interface AiProviderStreamCompletion {
  status: "completed" | "cancelled" | "failed";
  metadata: AiProviderMetadata;
  errorCode: AiErrorCode | null;
}

export interface AiStreamResult {
  /**
   * Text deltas only. The iterable throws a safe AiError if the provider fails
   * or the output exceeds its bound.
   */
  textStream: AsyncIterable<string>;
  /**
   * Always resolves. It never rejects, so a cancelled or abandoned stream does
   * not create an unhandled rejection.
   */
  completion: Promise<AiProviderStreamCompletion>;
  cancel(reason?: string): void;
}

export interface AiProvider {
  /** Stable identifier used in logs and evaluation metadata. */
  readonly id: string;
  /** Fake providers are never selectable in production. */
  readonly kind: "live" | "fake";
  generateText(request: AiProviderRequest): Promise<AiProviderTextResult>;
  streamText(request: AiProviderRequest): AiStreamResult;
  generateObject<T>(
    request: AiProviderRequest & {
      schema: z.ZodType<T>;
      schemaName: string;
      schemaDescription?: string;
    },
  ): Promise<AiProviderObjectResult<T>>;
}

export const EMPTY_AI_USAGE: AiUsage = {
  inputTokens: null,
  outputTokens: null,
  totalTokens: null,
  cacheReadTokens: null,
  cacheWriteTokens: null,
  reasoningTokens: null,
};
