import "server-only";

import { randomUUID } from "node:crypto";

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
import { reserveCostMicros } from "@/server/ai/usage";

interface OperationRecord {
  actorId: string;
  idempotencyKey: string;
  requestFingerprint: string;
  state: AiGovernanceState;
  reservationToken: string;
  executionToken: string | null;
  reservedCostMicros: number;
  leaseExpiresAt: string;
}

/**
 * In-memory governance test double.
 *
 * This enforces the Phase B contract shape (idempotency, fencing, single
 * begin, reservation state) so service tests can prove no ungoverned provider
 * call occurs. It is NOT durable and must never be used as a production
 * governor. Phase C replaces it with Postgres RPCs.
 */
export function createInMemoryAiGovernor(): AiUsageGovernor & {
  readonly operations: ReadonlyMap<string, OperationRecord>;
} {
  const byOperationId = new Map<string, OperationRecord>();
  const byIdempotency = new Map<string, string>();

  function key(actorId: string, idempotencyKey: string): string {
    return `${actorId}\u0000${idempotencyKey}`;
  }

  function getOperation(operationId: string): OperationRecord {
    const operation = byOperationId.get(operationId);
    if (!operation) {
      throw new AiError("operation_conflict");
    }
    return operation;
  }

  function assertActor(operation: OperationRecord, actorId: string): void {
    if (operation.actorId !== actorId) {
      throw new AiError("operation_conflict");
    }
  }

  return {
    durable: false as const,
    operations: byOperationId,

    async reserve(request: AiGovernanceReserveRequest): Promise<AiGovernanceReservation> {
      const existingId = byIdempotency.get(key(request.actorId, request.idempotencyKey));

      if (existingId) {
        const existing = getOperation(existingId);
        if (existing.requestFingerprint !== request.requestFingerprint) {
          throw new AiError("operation_conflict");
        }
        return {
          operationId: existingId,
          reservationToken: existing.reservationToken,
          state: existing.state,
          reservedCostMicros: existing.reservedCostMicros,
          leaseExpiresAt: existing.leaseExpiresAt,
        };
      }

      const reservedCostMicros = reserveCostMicros(
        request.policy,
        request.estimatedInputTokens,
        request.maxOutputTokens,
      );

      if (reservedCostMicros > request.policy.maxCostMicros) {
        throw new AiError("budget_exceeded");
      }

      const operationId = randomUUID();
      const reservation: OperationRecord = {
        actorId: request.actorId,
        idempotencyKey: request.idempotencyKey,
        requestFingerprint: request.requestFingerprint,
        state: "reserved",
        reservationToken: randomUUID(),
        executionToken: null,
        reservedCostMicros,
        leaseExpiresAt: new Date(Date.now() + request.policy.leaseMs).toISOString(),
      };

      byOperationId.set(operationId, reservation);
      byIdempotency.set(key(request.actorId, request.idempotencyKey), operationId);

      return {
        operationId,
        reservationToken: reservation.reservationToken,
        state: reservation.state,
        reservedCostMicros: reservation.reservedCostMicros,
        leaseExpiresAt: reservation.leaseExpiresAt,
      };
    },

    async begin(request: AiGovernanceBeginRequest): Promise<AiGovernanceExecution> {
      const operation = getOperation(request.operationId);
      assertActor(operation, request.actorId);

      if (operation.reservationToken !== request.reservationToken) {
        throw new AiError("execution_fence_conflict");
      }

      if (operation.state !== "reserved") {
        throw new AiError("operation_conflict");
      }

      operation.state = "running";
      operation.executionToken = randomUUID();

      return {
        operationId: request.operationId,
        executionToken: operation.executionToken,
        leaseExpiresAt: operation.leaseExpiresAt,
      };
    },

    async settle(request: AiGovernanceSettleRequest): Promise<void> {
      const operation = getOperation(request.operationId);
      assertActor(operation, request.actorId);

      if (operation.executionToken !== request.executionToken) {
        throw new AiError("execution_fence_conflict");
      }

      if (operation.state === "settled") {
        return;
      }

      if (operation.state !== "running" && operation.state !== "uncertain") {
        throw new AiError("operation_conflict");
      }

      operation.state = "settled";
    },

    async release(request: AiGovernanceReleaseRequest): Promise<void> {
      const operation = getOperation(request.operationId);
      assertActor(operation, request.actorId);

      if (request.reservationToken && operation.reservationToken !== request.reservationToken) {
        throw new AiError("execution_fence_conflict");
      }

      if (request.executionToken && operation.executionToken !== request.executionToken) {
        throw new AiError("execution_fence_conflict");
      }

      if (operation.state === "released") {
        return;
      }

      if (operation.state === "reserved" || operation.state === "running") {
        operation.state = "released";
        return;
      }

      throw new AiError("operation_conflict");
    },

    async markUncertain(request: AiGovernanceUncertainRequest): Promise<void> {
      const operation = getOperation(request.operationId);
      assertActor(operation, request.actorId);

      if (request.executionToken && operation.executionToken !== request.executionToken) {
        throw new AiError("execution_fence_conflict");
      }

      if (request.reservationToken && operation.reservationToken !== request.reservationToken) {
        throw new AiError("execution_fence_conflict");
      }

      if (operation.state === "uncertain" || operation.state === "settled") {
        return;
      }

      if (operation.state !== "running" && operation.state !== "reserved") {
        throw new AiError("operation_conflict");
      }

      operation.state = "uncertain";
    },
  };
}
