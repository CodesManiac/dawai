import { describe, expect, it } from "vitest";

import { createAiModelPolicyRegistry, defineAiModelPolicy } from "@/server/ai/policies";

const basePolicy = {
  id: "lesson.synthesis",
  version: "1.0.0",
  model: "anthropic/claude-haiku-5.5",
  provider: "anthropic",
  modes: ["text", "stream", "object"] as const,
  maxInputTokens: 4000,
  maxOutputTokens: 800,
  maxOutputCharacters: 8000,
  maxCostMicros: 5000,
  timeoutMs: 30_000,
  leaseMs: 45_000,
  pricing: {
    inputMicrosPerMillionTokens: 800_000,
    outputMicrosPerMillionTokens: 4_000_000,
    cacheReadMicrosPerMillionTokens: 0,
    cacheWriteMicrosPerMillionTokens: 0,
  },
  privacy: {
    zeroDataRetention: true,
    disallowPromptTraining: true,
  },
};

describe("AI model policies", () => {
  it("accepts a valid policy", () => {
    expect(defineAiModelPolicy(basePolicy).id).toBe("lesson.synthesis");
  });

  it("rejects policies missing ZDR or prompt-training guarantees", () => {
    expect(() =>
      defineAiModelPolicy({
        ...basePolicy,
        privacy: { zeroDataRetention: false, disallowPromptTraining: true },
      }),
    ).toThrow(expect.objectContaining({ code: "invalid_policy" }));
  });

  it("rejects duplicate policy IDs in a registry", () => {
    const policy = defineAiModelPolicy(basePolicy);
    expect(() => createAiModelPolicyRegistry([policy, policy])).toThrow(
      expect.objectContaining({ code: "invalid_policy" }),
    );
  });
});
