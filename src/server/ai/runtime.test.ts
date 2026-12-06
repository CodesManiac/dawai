import { describe, expect, it } from "vitest";

import { createAiProviderFromEnv } from "@/server/ai/runtime";

describe("AI runtime", () => {
  it("fails when no provider is configured", () => {
    expect(() => createAiProviderFromEnv({ env: {}, nodeEnv: "test" })).toThrow(
      expect.objectContaining({ code: "provider_not_configured" }),
    );
  });

  it("rejects fake provider in production", () => {
    expect(() =>
      createAiProviderFromEnv({
        env: { AI_PROVIDER: "fake", AI_ALLOW_FAKE_PROVIDER: "true" },
        nodeEnv: "production",
      }),
    ).toThrow(expect.objectContaining({ code: "fake_provider_forbidden" }));
  });

  it("rejects fake provider without explicit opt-in", () => {
    expect(() =>
      createAiProviderFromEnv({
        env: { AI_PROVIDER: "fake" },
        nodeEnv: "test",
      }),
    ).toThrow(expect.objectContaining({ code: "fake_provider_forbidden" }));
  });

  it("creates fake provider only with explicit non-production opt-in", () => {
    const provider = createAiProviderFromEnv({
      env: { AI_PROVIDER: "fake", AI_ALLOW_FAKE_PROVIDER: "true" },
      nodeEnv: "test",
    });
    expect(provider.kind).toBe("fake");
  });

  it("keeps live execution disabled by default", () => {
    expect(() =>
      createAiProviderFromEnv({
        env: { AI_PROVIDER: "gateway", AI_GATEWAY_API_KEY: "test" },
        nodeEnv: "test",
      }),
    ).toThrow(expect.objectContaining({ code: "live_execution_disabled" }));
  });
});
