import "server-only";

import { z } from "zod";

import { AiError } from "@/server/ai/errors";
import type {
  AiGovernanceBeginRequest,
  AiGovernanceExecution,
  AiGovernanceReleaseRequest,
  AiGovernanceReservation,
  AiGovernanceReserveRequest,
  AiGovernanceSettleRequest,
  AiGovernanceState,
  AiGovernanceUncertainRequest,
  AiUsageGovernor,
} from "@/server/ai/governance";
import {
  createAiGovernanceServiceRoleTransport,
  type AiGovernanceRpcName,
  type AiGovernanceServiceRoleTransport,
} from "@/server/supabase/ai-governance-transport";
import type { ServiceRoleRpcError } from "@/server/supabase/service-role";

const GOVERNANCE_STATES = [
  "reserved",
  "running",
  "settled",
  "released",
  "cancelled",
  "uncertain",
  "written_off",
] as const satisfies readonly AiGovernanceState[];

const databaseErrorSchema = z.string().min(1).max(64);

const ERROR_BY_DATABASE_CODE: Record<string, ConstructorParameters<typeof AiError>[0]> = {
  ai_invalid_request: "invalid_request",
  ai_limits_disabled: "ai_disabled",
  ai_entitlement_missing: "reservation_rejected",
  ai_price_missing: "invalid_configuration",
  ai_cost_limit: "budget_exceeded",
  ai_budget_exceeded: "budget_exceeded",
  ai_operation_limit: "budget_exceeded",
  ai_concurrency_limit: "reservation_rejected",
  ai_subject_blocked: "invalid_actor",
  ai_idempotency_conflict: "operation_conflict",
  ai_execution_fence_conflict: "execution_fence_conflict",
  ai_reservation_expired: "reservation_rejected",
  ai_execution_in_progress: "operation_conflict",
  ai_operation_not_found: "operation_conflict",
  ai_operation_conflict: "operation_conflict",
  ai_settlement_conflict: "settlement_failed",
  ai_usage_incomplete: "invalid_usage",
  ai_usage_invalid: "invalid_usage",
  ai_invalid_cost: "invalid_configuration",
  ai_cost_overflow: "invalid_configuration",
};

function mapRpcError(error: ServiceRoleRpcError): AiError {
  if (error.code === "28000") {
    return new AiError("invalid_actor");
  }

  if (error.code === "42501") {
    return new AiError("governance_unavailable");
  }

  if (error.code === "P0001" && typeof error.message === "string") {
    const parsed = databaseErrorSchema.safeParse(error.message);
    if (parsed.success) {
      const code = ERROR_BY_DATABASE_CODE[parsed.data];
      if (code) {
        return new AiError(code);
      }
    }
  }

  return new AiError("governance_unavailable");
}

const safeInteger = z
  .union([z.number(), z.string().regex(/^\d+$/)])
  .transform((value) => (typeof value === "number" ? value : Number(value)))
  .refine((value) => Number.isSafeInteger(value) && value >= 0, {
    message: "Expected a non-negative safe integer.",
  });

const timestamp = z.string().min(1);
const stateSchema = z.enum(GOVERNANCE_STATES);

const reservationRowSchema = z.object({
  operation_id: z.uuid(),
  reservation_token: z.uuid(),
  state: stateSchema,
  reserved_cost_micros: safeInteger,
  lease_expires_at: timestamp,
});

const executionRowSchema = z.object({
  operation_id: z.uuid(),
  execution_token: z.uuid(),
  lease_expires_at: timestamp,
});

const maintenanceRowSchema = z.object({
  released_count: safeInteger,
  uncertain_count: safeInteger,
});

const reserveResponseSchema = z.union([
  z.array(reservationRowSchema).length(1),
  reservationRowSchema,
]);
const beginResponseSchema = z.union([z.array(executionRowSchema).length(1), executionRowSchema]);
const maintenanceResponseSchema = z.union([
  z.array(maintenanceRowSchema).length(1),
  maintenanceRowSchema,
]);

function firstRow<T>(value: T | T[]): T {
  return Array.isArray(value) ? value[0]! : value;
}

export interface DurableAiGovernanceReconcileInput {
  operationId: string;
  evidenceSource: "gateway_generation" | "manual_review";
  usage: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number | null;
    cacheReadTokens: number | null;
    cacheWriteTokens: number | null;
    reasoningTokens: number | null;
  };
  actualCostMicros: number | null;
  finishReason: string;
  generationId: string | null;
  providerId: string | null;
  modelId: string | null;
}

export interface DurableAiGovernance extends AiUsageGovernor {
  readonly durable: true;
  reconcile(input: DurableAiGovernanceReconcileInput): Promise<void>;
  expireStaleOperations(limit?: number): Promise<{
    releasedCount: number;
    uncertainCount: number;
  }>;
}

export interface DurableAiGovernorOptions {
  /** Test seam only. Production callers must not supply a fabricated transport. */
  transport?: AiGovernanceServiceRoleTransport;
}

/**
 * Postgres-backed durable governor.
 *
 * No production wiring is provided in Phase C. Live provider execution remains
 * unconditionally blocked in AiInvocationService until Phase D approval. This
 * adapter exists so the trusted composition root can be built and tested with a
 * real service-role RPC transport once that approval exists.
 */
export function createDurableAiGovernor(
  options: DurableAiGovernorOptions = {},
): DurableAiGovernance {
  const transport = options.transport ?? createAiGovernanceServiceRoleTransport();

  async function call(name: AiGovernanceRpcName, args: Record<string, unknown>): Promise<unknown> {
    let response: Awaited<ReturnType<AiGovernanceServiceRoleTransport["rpc"]>>;

    try {
      response = await transport.rpc(name, args);
    } catch {
      throw new AiError("governance_unavailable");
    }

    if (response.error) {
      throw mapRpcError(response.error);
    }

    return response.data;
  }

  return {
    durable: true as const,

    async reserve(request: AiGovernanceReserveRequest): Promise<AiGovernanceReservation> {
      const data = await call("dawai_ai_reserve_operation", {
        p_actor_id: request.actorId,
        p_idempotency_key: request.idempotencyKey,
        p_request_fingerprint: request.requestFingerprint,
        p_fingerprint_key_version: request.fingerprintKeyVersion,
        p_operation_type: request.operationType,
        p_operation_version: request.operationVersion,
        p_model_policy_id: request.policy.id,
        p_model_policy_version: request.policy.version,
        p_provider_id: request.policy.provider,
        p_model_id: request.policy.model,
        p_mode: request.mode,
        p_estimated_input_tokens: request.estimatedInputTokens,
        p_max_input_tokens: request.policy.maxInputTokens,
        p_max_output_tokens: request.policy.maxOutputTokens,
        p_max_output_characters: request.policy.maxOutputCharacters,
        p_timeout_ms: request.policy.timeoutMs,
        p_policy_max_cost_micros: request.policy.maxCostMicros,
      });

      const parsed = reserveResponseSchema.safeParse(data);
      if (!parsed.success) {
        throw new AiError("governance_unavailable");
      }

      const row = firstRow(parsed.data);
      return {
        operationId: row.operation_id,
        reservationToken: row.reservation_token,
        state: row.state,
        reservedCostMicros: row.reserved_cost_micros,
        leaseExpiresAt: row.lease_expires_at,
      };
    },

    async begin(request: AiGovernanceBeginRequest): Promise<AiGovernanceExecution> {
      const data = await call("dawai_ai_begin_operation", {
        p_actor_id: request.actorId,
        p_operation_id: request.operationId,
        p_reservation_token: request.reservationToken,
      });

      const parsed = beginResponseSchema.safeParse(data);
      if (!parsed.success) {
        throw new AiError("governance_unavailable");
      }

      const row = firstRow(parsed.data);
      return {
        operationId: row.operation_id,
        executionToken: row.execution_token,
        leaseExpiresAt: row.lease_expires_at,
      };
    },

    async settle(request: AiGovernanceSettleRequest): Promise<void> {
      await call("dawai_ai_settle_operation", {
        p_actor_id: request.actorId,
        p_operation_id: request.operationId,
        p_execution_token: request.executionToken,
        p_outcome: request.outcome,
        p_input_tokens: request.usage.inputTokens,
        p_output_tokens: request.usage.outputTokens,
        p_total_tokens: request.usage.totalTokens,
        p_cache_read_tokens: request.usage.cacheReadTokens,
        p_cache_write_tokens: request.usage.cacheWriteTokens,
        p_reasoning_tokens: request.usage.reasoningTokens,
        p_finish_reason: request.finishReason,
        p_provider_id: request.providerId,
        p_model_id: request.modelId,
        p_generation_id: request.generationId,
      });
    },

    async release(request: AiGovernanceReleaseRequest): Promise<void> {
      await call("dawai_ai_release_operation", {
        p_actor_id: request.actorId,
        p_operation_id: request.operationId,
        p_reservation_token: request.reservationToken ?? null,
        p_execution_token: request.executionToken ?? null,
        p_reason: request.reason,
      });
    },

    async markUncertain(request: AiGovernanceUncertainRequest): Promise<void> {
      await call("dawai_ai_mark_uncertain", {
        p_actor_id: request.actorId,
        p_operation_id: request.operationId,
        p_execution_token: request.executionToken ?? null,
        p_reservation_token: request.reservationToken ?? null,
        p_reason_code: request.reason,
        p_input_tokens: request.usage?.inputTokens ?? null,
        p_output_tokens: request.usage?.outputTokens ?? null,
        p_total_tokens: request.usage?.totalTokens ?? null,
        p_cache_read_tokens: request.usage?.cacheReadTokens ?? null,
        p_cache_write_tokens: request.usage?.cacheWriteTokens ?? null,
        p_reasoning_tokens: request.usage?.reasoningTokens ?? null,
        p_generation_id: request.generationId,
        p_provider_id: request.providerId,
        p_model_id: request.modelId,
      });
    },

    async reconcile(input: DurableAiGovernanceReconcileInput): Promise<void> {
      await call("dawai_ai_reconcile_operation", {
        p_operation_id: input.operationId,
        p_evidence_source: input.evidenceSource,
        p_input_tokens: input.usage.inputTokens,
        p_output_tokens: input.usage.outputTokens,
        p_total_tokens: input.usage.totalTokens,
        p_cache_read_tokens: input.usage.cacheReadTokens,
        p_cache_write_tokens: input.usage.cacheWriteTokens,
        p_reasoning_tokens: input.usage.reasoningTokens,
        p_actual_cost_micros: input.actualCostMicros,
        p_finish_reason: input.finishReason,
        p_generation_id: input.generationId,
        p_provider_id: input.providerId,
        p_model_id: input.modelId,
      });
    },

    async expireStaleOperations(limit = 100) {
      const data = await call("dawai_ai_expire_stale_operations", {
        p_limit: limit,
      });

      const parsed = maintenanceResponseSchema.safeParse(data);
      if (!parsed.success) {
        throw new AiError("governance_unavailable");
      }

      const row = firstRow(parsed.data);
      return {
        releasedCount: row.released_count,
        uncertainCount: row.uncertain_count,
      };
    },
  };
}
