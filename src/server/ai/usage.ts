import "server-only";

import { createHmac } from "node:crypto";

import { z } from "zod";

import { AiError } from "@/server/ai/errors";
import type { AiMessage, AiUsage } from "@/server/ai/provider";
import type { AiModelPolicy } from "@/server/ai/policies";

/**
 * Conservative, dependency-free token estimation.
 *
 * This is not a tokenizer. It deliberately overestimates typical English text
 * (three characters per token instead of roughly four) and adds per-message
 * overhead. The provider's reported usage is authoritative for settlement. An
 * estimate that exceeds the policy cap rejects the request before a call.
 */
const CHARACTERS_PER_TOKEN = 3;
const MESSAGE_OVERHEAD_TOKENS = 12;
const SCHEMA_OVERHEAD_TOKENS = 64;

export function estimateTokensForText(text: string): number {
  return Math.ceil(text.length / CHARACTERS_PER_TOKEN);
}

export function estimateInputTokens(messages: readonly AiMessage[], schema?: z.ZodType): number {
  let total = 0;

  for (const message of messages) {
    total += estimateTokensForText(message.content) + MESSAGE_OVERHEAD_TOKENS;
  }

  if (schema) {
    total += estimateTokensForText(serializeSchema(schema)) + SCHEMA_OVERHEAD_TOKENS;
  }

  return total;
}

function serializeSchema(schema: z.ZodType): string {
  try {
    return JSON.stringify(z.toJSONSchema(schema, { io: "output" }));
  } catch {
    throw new AiError("invalid_operation");
  }
}

function ceilMicros(tokens: number, microsPerMillionTokens: number): number {
  if (
    !Number.isSafeInteger(tokens) ||
    tokens < 0 ||
    !Number.isSafeInteger(microsPerMillionTokens) ||
    microsPerMillionTokens < 0
  ) {
    throw new AiError("invalid_request");
  }

  const numerator = BigInt(tokens) * BigInt(microsPerMillionTokens);
  const denominator = 1_000_000n;
  const quotient = numerator / denominator;
  const remainder = numerator % denominator;
  const result = quotient + (remainder > 0n ? 1n : 0n);

  if (result > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new AiError("invalid_request");
  }

  return Number(result);
}

export function reserveCostMicros(
  policy: AiModelPolicy,
  estimatedInputTokens: number,
  maxOutputTokens: number,
): number {
  const inputCost = ceilMicros(estimatedInputTokens, policy.pricing.inputMicrosPerMillionTokens);
  const outputCost = ceilMicros(maxOutputTokens, policy.pricing.outputMicrosPerMillionTokens);
  // Cache pricing can increase cost above plain input pricing. Reserve
  // conservatively by including the worst-case cache surcharge for the
  // estimated input tokens. Reasoning tokens are accounted as output/usage and
  // must never be treated as zero during settlement validation.
  const cacheReadCost = ceilMicros(
    estimatedInputTokens,
    policy.pricing.cacheReadMicrosPerMillionTokens,
  );
  const cacheWriteCost = ceilMicros(
    estimatedInputTokens,
    policy.pricing.cacheWriteMicrosPerMillionTokens,
  );
  const cacheCost = Math.max(cacheReadCost, cacheWriteCost);
  const total = inputCost + outputCost + cacheCost;

  if (!Number.isSafeInteger(total) || total < 0) {
    throw new AiError("invalid_request");
  }

  return total;
}

/**
 * Validate provider-reported usage. Missing values are not zero.
 */
export function assertCompleteUsage(usage: AiUsage): void {
  const required: Array<keyof AiUsage> = ["inputTokens", "outputTokens"];

  if (required.some((key) => usage[key] === null)) {
    throw new AiError("missing_usage", { chargeState: "uncertain" });
  }

  validateNullableTokenCount(usage.inputTokens);
  validateNullableTokenCount(usage.outputTokens);
  validateNullableTokenCount(usage.totalTokens);
  validateNullableTokenCount(usage.cacheReadTokens);
  validateNullableTokenCount(usage.cacheWriteTokens);
  validateNullableTokenCount(usage.reasoningTokens);
}

function validateNullableTokenCount(value: number | null): void {
  if (value === null) {
    return;
  }

  if (!Number.isSafeInteger(value) || value < 0) {
    throw new AiError("invalid_usage", { chargeState: "uncertain" });
  }
}

export function assertOutputWithinBounds(text: string, maxCharacters: number): void {
  if (text.length > maxCharacters) {
    throw new AiError("output_too_large", { chargeState: "uncertain" });
  }
}

export interface AiRequestFingerprintInput {
  secret: string;
  keyVersion: string;
  operationId: string;
  operationVersion: string;
  mode: string;
  modelPolicyId: string;
  modelPolicyVersion: string;
  maxOutputTokens: number;
  maxOutputCharacters: number;
  timeoutMs: number;
  messages: readonly AiMessage[];
  schema?: z.ZodType;
}

/**
 * Create a keyed request fingerprint.
 *
 * The ledger stores this value instead of prompt/source text. HMAC prevents a
 * plain-hash dictionary attack against short or predictable source snippets.
 * The key version is stored separately so a future deletion/de-identification
 * path can rotate or remove the mapping without rewriting financial totals.
 */
function canonicalizeMessages(messages: readonly AiMessage[]): Array<{
  role: AiMessage["role"];
  content: string;
}> {
  return messages.map((message) => {
    if (
      typeof message !== "object" ||
      message === null ||
      (message.role !== "system" && message.role !== "user" && message.role !== "assistant") ||
      typeof message.content !== "string" ||
      Object.keys(message).length !== 2 ||
      !("role" in message) ||
      !("content" in message)
    ) {
      throw new AiError("invalid_request");
    }

    return { role: message.role, content: message.content };
  });
}

function assertFingerprintNumber(value: number): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new AiError("invalid_request");
  }
}

export function createRequestFingerprint(input: AiRequestFingerprintInput): string {
  if (input.secret.length < 32) {
    throw new AiError("invalid_configuration");
  }

  if (
    typeof input.keyVersion !== "string" ||
    input.keyVersion.length === 0 ||
    input.keyVersion.length > 64
  ) {
    throw new AiError("invalid_configuration");
  }

  for (const value of [
    input.operationId,
    input.operationVersion,
    input.mode,
    input.modelPolicyId,
    input.modelPolicyVersion,
  ]) {
    if (typeof value !== "string" || value.length === 0) {
      throw new AiError("invalid_request");
    }
  }

  assertFingerprintNumber(input.maxOutputTokens);
  assertFingerprintNumber(input.maxOutputCharacters);
  assertFingerprintNumber(input.timeoutMs);

  const payload = JSON.stringify({
    v: 1,
    operationId: input.operationId,
    operationVersion: input.operationVersion,
    mode: input.mode,
    modelPolicyId: input.modelPolicyId,
    modelPolicyVersion: input.modelPolicyVersion,
    maxOutputTokens: input.maxOutputTokens,
    maxOutputCharacters: input.maxOutputCharacters,
    timeoutMs: input.timeoutMs,
    messages: canonicalizeMessages(input.messages),
    schema: input.schema ? serializeSchema(input.schema) : null,
  });

  return createHmac("sha256", input.secret)
    .update(`${input.keyVersion}\u0000${payload}`)
    .digest("hex");
}
