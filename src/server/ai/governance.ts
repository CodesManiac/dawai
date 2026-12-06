import "server-only";

import type { AiFinishReason, AiUsage } from "@/server/ai/provider";
import type { AiModelPolicy } from "@/server/ai/policies";

/**
 * Durable usage-governance contract.
 *
 * Phase B defines the boundary and an in-memory test double only. Phase C owns
 * the Postgres implementation: atomic reservations, deterministic lock order,
 * UTC windows, in-flight counters, fenced execution tokens, settlement, and
 * reconciliation. Do not add an application-only store that could be mistaken
 * for the durable governor.
 */
export type AiGovernanceState =
  "reserved" | "running" | "settled" | "released" | "cancelled" | "uncertain" | "written_off";

export interface AiGovernanceReserveRequest {
  actorId: string;
  idempotencyKey: string;
  requestFingerprint: string;
  fingerprintKeyVersion: string;
  operationType: string;
  operationVersion: string;
  mode: "text" | "stream" | "object";
  policy: AiModelPolicy;
  estimatedInputTokens: number;
  maxOutputTokens: number;
}

export interface AiGovernanceReservation {
  operationId: string;
  reservationToken: string;
  state: AiGovernanceState;
  reservedCostMicros: number;
  /** Database-time lease. Reservations crossing UTC boundaries remain attached to their original period. */
  leaseExpiresAt: string;
}

export interface AiGovernanceBeginRequest {
  actorId: string;
  operationId: string;
  reservationToken: string;
}

export interface AiGovernanceExecution {
  operationId: string;
  /** Fenced to this operation and attempt. It cannot authorize a later request. */
  executionToken: string;
  leaseExpiresAt: string;
}

export interface AiGovernanceSettleRequest {
  actorId: string;
  operationId: string;
  executionToken: string;
  outcome: "completed" | "cancelled" | "failed";
  usage: AiUsage;
  finishReason: AiFinishReason;
  providerId: string | null;
  modelId: string | null;
  generationId: string | null;
  /**
   * Final cost if known. Null means Phase C must reconcile from Gateway
   * generation metadata; it is never treated as zero.
   */
  actualCostMicros: number | null;
}

export type AiGovernanceReleaseReason =
  "before_begin" | "definitive_no_charge" | "cancelled_before_provider";

export interface AiGovernanceReleaseRequest {
  actorId: string;
  operationId: string;
  reservationToken?: string;
  executionToken?: string;
  reason: AiGovernanceReleaseReason;
}

export interface AiGovernanceUncertainRequest {
  actorId: string;
  operationId: string;
  executionToken?: string;
  reservationToken?: string;
  reason: string;
  usage: AiUsage | null;
  generationId: string | null;
  providerId: string | null;
  modelId: string | null;
}

/**
 * All transitions are idempotent with the same evidence. Conflicting evidence
 * is a reconciliation conflict, never a silent overwrite.
 *
 * `durable` must be true only for the reviewed Phase C Postgres governor.
 * Test doubles must set it false. Live provider execution is rejected unless
 * the governor is durable, so Phase B cannot authorize live traffic with an
 * in-memory governor.
 */
export interface AiUsageGovernor {
  readonly durable: boolean;
  reserve(request: AiGovernanceReserveRequest): Promise<AiGovernanceReservation>;
  begin(request: AiGovernanceBeginRequest): Promise<AiGovernanceExecution>;
  settle(request: AiGovernanceSettleRequest): Promise<void>;
  release(request: AiGovernanceReleaseRequest): Promise<void>;
  markUncertain(request: AiGovernanceUncertainRequest): Promise<void>;
}
