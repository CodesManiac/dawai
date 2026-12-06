import { describe, expect, it, vi } from "vitest";

import { createDurableAiGovernor } from "@/server/ai/durable-governor";
import type { AiError } from "@/server/ai/errors";
import type { AiGovernanceReserveRequest } from "@/server/ai/governance";
import { defineAiModelPolicy } from "@/server/ai/policies";

const policy = defineAiModelPolicy({
  id: "lesson.generate",
  version: "1.0.0",
  model: "fake/model",
  provider: "fake-provider",
  modes: ["text"],
  maxInputTokens: 200,
  maxOutputTokens: 100,
  maxOutputCharacters: 1000,
  maxCostMicros: 10000,
  timeoutMs: 5000,
  leaseMs: 5000,
  pricing: {
    inputMicrosPerMillionTokens: 1_000_000,
    outputMicrosPerMillionTokens: 2_000_000,
    cacheReadMicrosPerMillionTokens: 0,
    cacheWriteMicrosPerMillionTokens: 0,
  },
  privacy: { zeroDataRetention: true, disallowPromptTraining: true },
});

const baseRequest: AiGovernanceReserveRequest = {
  actorId: "actor-1",
  idempotencyKey: "idem-1",
  requestFingerprint: "f".repeat(64),
  fingerprintKeyVersion: "v1",
  operationType: "lesson.generate",
  operationVersion: "1.0.0",
  mode: "text",
  policy,
  estimatedInputTokens: 100,
  maxOutputTokens: 100,
};

function row(overrides: Record<string, unknown> = {}) {
  return {
    operation_id: "11111111-1111-4111-8111-111111111111",
    reservation_token: "22222222-2222-4222-8222-222222222222",
    state: "reserved",
    reserved_cost_micros: 123,
    lease_expires_at: "2026-12-06T00:00:00.000Z",
    ...overrides,
  };
}

describe("createDurableAiGovernor", () => {
  it("maps reserve RPC rows to governance reservations", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: [row()], error: null });
    const governor = createDurableAiGovernor({
      transport: { rpc } as never,
    });

    const result = await governor.reserve(baseRequest);

    expect(rpc).toHaveBeenCalledWith("dawai_ai_reserve_operation", {
      p_actor_id: baseRequest.actorId,
      p_idempotency_key: baseRequest.idempotencyKey,
      p_request_fingerprint: baseRequest.requestFingerprint,
      p_fingerprint_key_version: baseRequest.fingerprintKeyVersion,
      p_operation_type: baseRequest.operationType,
      p_operation_version: baseRequest.operationVersion,
      p_model_policy_id: baseRequest.policy.id,
      p_model_policy_version: baseRequest.policy.version,
      p_provider_id: baseRequest.policy.provider,
      p_model_id: baseRequest.policy.model,
      p_mode: baseRequest.mode,
      p_estimated_input_tokens: baseRequest.estimatedInputTokens,
      p_max_input_tokens: baseRequest.policy.maxInputTokens,
      p_max_output_tokens: baseRequest.policy.maxOutputTokens,
      p_max_output_characters: baseRequest.policy.maxOutputCharacters,
      p_timeout_ms: baseRequest.policy.timeoutMs,
      p_policy_max_cost_micros: baseRequest.policy.maxCostMicros,
    });
    expect(result).toEqual({
      operationId: "11111111-1111-4111-8111-111111111111",
      reservationToken: "22222222-2222-4222-8222-222222222222",
      state: "reserved",
      reservedCostMicros: 123,
      leaseExpiresAt: "2026-12-06T00:00:00.000Z",
    });
  });

  it("maps budget errors to safe AiError codes", async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: null,
      error: { message: "ai_budget_exceeded", code: "P0001" },
    });
    const governor = createDurableAiGovernor({
      transport: { rpc } as never,
    });

    await expect(governor.reserve(baseRequest)).rejects.toMatchObject({
      name: "AiError",
      code: "budget_exceeded",
    } satisfies Partial<AiError>);
  });

  it("fails closed on malformed RPC responses", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: [{ bad: true }], error: null });
    const governor = createDurableAiGovernor({
      transport: { rpc } as never,
    });

    await expect(governor.reserve(baseRequest)).rejects.toMatchObject({
      name: "AiError",
      code: "governance_unavailable",
    });
  });

  it("does not expose provider bypass methods and is marked durable", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: [row()], error: null });
    const governor = createDurableAiGovernor({
      transport: { rpc } as never,
    });

    expect(governor.durable).toBe(true);
    expect("invoke" in governor).toBe(false);
  });
});
