import "server-only";

import { z } from "zod";

import { AiError } from "@/server/ai/errors";

/**
 * Trusted, versioned model policy.
 *
 * A feature names a policy ID, never a vendor model string. The registry is
 * server-only code. Phase B intentionally ships no production policy: a model
 * cannot be selected until Phase D approves one.
 */
export const AI_OUTPUT_MODES = ["text", "stream", "object"] as const;
export type AiOutputMode = (typeof AI_OUTPUT_MODES)[number];

const identifier = z.string().regex(/^[a-z][a-z0-9._-]{2,80}$/);
const version = z.string().regex(/^\d+\.\d+\.\d+$/);
const modelSlug = z.string().regex(/^[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._-]*$/);
const providerSlug = z.string().regex(/^[a-z0-9][a-z0-9._-]*$/);
const positiveInteger = z.number().int().positive();
const nonNegativeInteger = z.number().int().nonnegative();

const pricingSchema = z.strictObject({
  inputMicrosPerMillionTokens: nonNegativeInteger,
  outputMicrosPerMillionTokens: nonNegativeInteger,
  cacheReadMicrosPerMillionTokens: nonNegativeInteger,
  cacheWriteMicrosPerMillionTokens: nonNegativeInteger,
});

const policySchema = z
  .strictObject({
    id: identifier,
    version,
    model: modelSlug,
    provider: providerSlug,
    modes: z.array(z.enum(AI_OUTPUT_MODES)).min(1).max(AI_OUTPUT_MODES.length),
    maxInputTokens: positiveInteger,
    maxOutputTokens: positiveInteger,
    maxOutputCharacters: positiveInteger,
    maxCostMicros: nonNegativeInteger,
    timeoutMs: z.number().int().min(1).max(120_000),
    leaseMs: z.number().int().min(1).max(300_000),
    temperature: z.number().min(0).max(2).optional(),
    pricing: pricingSchema,
    privacy: z.strictObject({
      zeroDataRetention: z.literal(true),
      disallowPromptTraining: z.literal(true),
    }),
  })
  .superRefine((value, context) => {
    if (new Set(value.modes).size !== value.modes.length) {
      context.addIssue({ code: "custom", path: ["modes"], message: "Duplicate output mode." });
    }

    if (value.leaseMs < value.timeoutMs) {
      context.addIssue({
        code: "custom",
        path: ["leaseMs"],
        message: "The lease must not be shorter than the operation timeout.",
      });
    }
  });

export type AiModelPricing = z.infer<typeof pricingSchema>;
export type AiModelPolicy = z.infer<typeof policySchema>;

export function defineAiModelPolicy(input: unknown): AiModelPolicy {
  const result = policySchema.safeParse(input);

  if (!result.success) {
    throw new AiError("invalid_policy");
  }

  return result.data;
}

export interface AiModelPolicyRegistry {
  get(policyId: string): AiModelPolicy | undefined;
}

/**
 * Create an immutable registry from reviewed policy definitions.
 *
 * Duplicate IDs are rejected so a later definition cannot silently replace an
 * audited policy. Version changes are explicit code changes.
 */
export function createAiModelPolicyRegistry(
  policies: readonly AiModelPolicy[],
): AiModelPolicyRegistry {
  const byId = new Map<string, AiModelPolicy>();

  for (const policy of policies) {
    if (byId.has(policy.id)) {
      throw new AiError("invalid_policy");
    }

    byId.set(policy.id, Object.freeze(policy));
  }

  return {
    get(policyId) {
      return byId.get(policyId);
    },
  };
}
