import { execFileSync } from "node:child_process";

import { describe, expect, it } from "vitest";

import { createDurableAiGovernor } from "@/server/ai/durable-governor";
import { AiError } from "@/server/ai/errors";
import { createAiModelPolicyRegistry, defineAiModelPolicy } from "@/server/ai/policies";
import { createFakeAiProvider } from "@/server/ai/providers/fake";
import { createAiInvocationService } from "@/server/ai/service";
import type {
  AiGovernanceRpcName,
  AiGovernanceServiceRoleTransport,
} from "@/server/supabase/ai-governance-transport";
import type { AiProviderRequest } from "@/server/ai/provider";

const dbUrl = process.env.DAWAI_AI_INTEGRATION_DATABASE_URL;
const psql = process.env.DAWAI_AI_INTEGRATION_PSQL ?? "psql";

const describeIfDb = dbUrl ? describe : describe.skip;

function sqlQuote(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Invalid number");
    return String(value);
  }
  if (typeof value === "string") return `'${value.replace(/'/g, "''")}'`;
  throw new Error(`Unsupported SQL value: ${typeof value}`);
}

const VOID_RPC = new Set([
  "dawai_ai_settle_operation",
  "dawai_ai_release_operation",
  "dawai_ai_mark_uncertain",
  "dawai_ai_reconcile_operation",
]);

function rpcSql(functionName: string, args: Record<string, unknown>): string {
  const entries = Object.entries(args);
  const sqlArgs = entries.map(([key, value]) => `${key} => ${sqlQuote(value)}`).join(", ");
  if (VOID_RPC.has(functionName)) {
    return `select public.${functionName}(${sqlArgs});`;
  }
  return `select to_jsonb(t) from public.${functionName}(${sqlArgs}) as t;`;
}

class PsqlTransport implements AiGovernanceServiceRoleTransport {
  async rpc<T>(
    functionName: string,
    args: Record<string, unknown>,
  ): Promise<{
    data: T | null;
    error: { message?: string; code?: string; details?: string; hint?: string } | null;
  }> {
    const sql = rpcSql(functionName, args);
    try {
      const out = execFileSync(psql, [dbUrl as string, "-v", "ON_ERROR_STOP=1", "-At", "-c", sql], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }).trim();
      if (!out || VOID_RPC.has(functionName)) return { data: null, error: null };
      const lines = out
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as unknown);
      const data = (lines.length === 1 ? lines[0] : lines) as T;
      return { data, error: null };
    } catch (error) {
      const stderr =
        error instanceof Error && "stderr" in error
          ? String((error as { stderr?: unknown }).stderr ?? "")
          : String(error);
      const codeMatch = stderr.match(/ERROR:\s+([a-z0-9_]+)(?::|\n|$)/i);
      const dbCode = codeMatch?.[1]?.trim();
      return {
        data: null,
        error: { code: dbCode ? "P0001" : undefined, message: dbCode ?? stderr.slice(0, 200) },
      };
    }
  }
}

const actorId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const fingerprintSecret = "integration-test-secret-that-is-long-enough-32";

const policy = defineAiModelPolicy({
  id: "lesson.generate",
  version: "1.0.0",
  model: "fake/model",
  provider: "fake-provider",
  modes: ["text", "stream", "object"],
  maxInputTokens: 500,
  maxOutputTokens: 100,
  maxOutputCharacters: 200,
  maxCostMicros: 10000,
  timeoutMs: 5_000,
  leaseMs: 10_000,
  pricing: {
    inputMicrosPerMillionTokens: 1_000_000,
    outputMicrosPerMillionTokens: 2_000_000,
    cacheReadMicrosPerMillionTokens: 0,
    cacheWriteMicrosPerMillionTokens: 0,
  },
  privacy: { zeroDataRetention: true, disallowPromptTraining: true },
});

function makeService(provider = createFakeAiProvider(), policyOverride = policy) {
  const governor = createDurableAiGovernor({ transport: new PsqlTransport() });
  const service = createAiInvocationService({
    provider,
    governor,
    policies: createAiModelPolicyRegistry([policyOverride]),
    fingerprintSecret,
    fingerprintKeyVersion: "v1",
    environment: "test",
  });
  return { service, provider, governor };
}

function q(sql: string): string {
  return execFileSync(psql, [dbUrl as string, "-v", "ON_ERROR_STOP=1", "-At", "-c", sql], {
    encoding: "utf8",
  }).trim();
}

class FlakyTransport implements AiGovernanceServiceRoleTransport {
  constructor(
    private readonly inner: AiGovernanceServiceRoleTransport,
    private readonly failOn: Set<string>,
  ) {}
  async rpc(functionName: AiGovernanceRpcName, args: Record<string, unknown>) {
    if (this.failOn.has(functionName)) {
      return { data: null, error: { code: "P0001", message: "injected_transport_failure" } };
    }
    return this.inner.rpc(functionName, args);
  }
}
describeIfDb("durable governor integration (real Postgres RPCs)", () => {
  it("reserves, invokes, and settles a successful text call", async () => {
    let calls = 0;
    const provider = {
      ...createFakeAiProvider(),
      async generateText(request: AiProviderRequest) {
        calls += 1;
        return (
          createFakeAiProvider() as unknown as Parameters<
            typeof createAiInvocationService
          >[0]["provider"]
        ).generateText(request);
      },
    };
    const { service } = makeService(
      provider as unknown as Parameters<typeof createAiInvocationService>[0]["provider"],
    );
    const before = Number(q("select count(*) from public.ai_operations;"));
    const result = await service.generateText({
      actorId,
      idempotencyKey: "int-success-1",
      input: "hello",
      operation: {
        id: "lesson.generate",
        version: "1.0.0",
        modelPolicyId: "lesson.generate",
        mode: "text",
        maxOutputTokens: 50,
        maxOutputCharacters: 200,
        timeoutMs: 1000,
        buildMessages: () => [{ role: "user", content: "hello" }],
      },
    });
    expect(result.status).toBe("completed");
    expect(calls).toBe(1);
    const row = q(
      "select state||'|'||settlement_outcome from public.ai_operations where idempotency_key='int-success-1';",
    );
    expect(row).toBe("settled|completed");
    const after = Number(q("select count(*) from public.ai_operations;"));
    expect(after).toBe(before + 1);
  });

  it("rejects reservation before provider invocation when budget is exceeded", async () => {
    let calls = 0;
    const provider = {
      ...createFakeAiProvider(),
      async generateText(request: AiProviderRequest) {
        calls += 1;
        return (
          createFakeAiProvider() as unknown as Parameters<
            typeof createAiInvocationService
          >[0]["provider"]
        ).generateText(request);
      },
    };
    const tiny = defineAiModelPolicy({ ...policy, maxCostMicros: 1 });
    const { service } = makeService(
      provider as unknown as Parameters<typeof createAiInvocationService>[0]["provider"],
      tiny,
    );
    await expect(
      service.generateText({
        actorId,
        idempotencyKey: "int-budget-reject-1",
        input: "hello",
        operation: {
          id: "lesson.generate",
          version: "1.0.0",
          modelPolicyId: "lesson.generate",
          mode: "text",
          maxOutputTokens: 50,
          maxOutputCharacters: 200,
          timeoutMs: 1000,
          buildMessages: () => [{ role: "user", content: "hello" }],
        },
      }),
    ).rejects.toMatchObject({ code: "budget_exceeded" });
    expect(calls).toBe(0);
  });

  it("releases a definitive no-charge provider failure", async () => {
    const provider = {
      ...createFakeAiProvider(),
      async generateText() {
        throw new AiError("provider_authentication", { chargeState: "not_charged" });
      },
    };
    const { service } = makeService(
      provider as unknown as Parameters<typeof createAiInvocationService>[0]["provider"],
    );
    await expect(
      service.generateText({
        actorId,
        idempotencyKey: "int-nocharge-1",
        input: "hello",
        operation: {
          id: "lesson.generate",
          version: "1.0.0",
          modelPolicyId: "lesson.generate",
          mode: "text",
          maxOutputTokens: 50,
          maxOutputCharacters: 200,
          timeoutMs: 1000,
          buildMessages: () => [{ role: "user", content: "hello" }],
        },
      }),
    ).rejects.toMatchObject({ code: "provider_authentication" });
    const row = q(
      "select state||'|'||coalesce(last_error_code,'') from public.ai_operations where idempotency_key='int-nocharge-1';",
    );
    expect(row).toBe("released|definitive_no_charge");
  });

  it("marks uncertain when usage is missing after provider success", async () => {
    const provider = {
      ...createFakeAiProvider(),
      async generateText() {
        return {
          text: "ok",
          metadata: {
            providerId: "fake-provider",
            modelId: "fake/model",
            gatewayGenerationId: null,
            usage: {
              inputTokens: null,
              outputTokens: null,
              totalTokens: null,
              cacheReadTokens: null,
              cacheWriteTokens: null,
              reasoningTokens: null,
            },
            costMicros: null,
            latencyMs: 1,
            finishReason: "stop" as const,
            promptTrainingDisallowed: true,
            zeroDataRetention: true,
          },
        };
      },
    };
    const { service } = makeService(
      provider as unknown as Parameters<typeof createAiInvocationService>[0]["provider"],
    );
    await expect(
      service.generateText({
        actorId,
        idempotencyKey: "int-missing-usage-1",
        input: "hello",
        operation: {
          id: "lesson.generate",
          version: "1.0.0",
          modelPolicyId: "lesson.generate",
          mode: "text",
          maxOutputTokens: 50,
          maxOutputCharacters: 200,
          timeoutMs: 1000,
          buildMessages: () => [{ role: "user", content: "hello" }],
        },
      }),
    ).rejects.toBeTruthy();
    const row = q(
      "select state from public.ai_operations where idempotency_key='int-missing-usage-1';",
    );
    expect(row).toBe("uncertain");
  });
  it("rejects begin-execution conflict before provider invocation (active execution in progress)", async () => {
    const reserve = q(
      `select operation_id::text || '|' || reservation_token::text from public.dawai_ai_reserve_operation('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','int-begin-conflict-1','${"1".repeat(64)}','v1','lesson.generate','1.0.0','lesson.generate','1.0.0','fake-provider','fake/model','text',10,100,100,200,5000,10000);`,
    );
    const [opId, resTok] = reserve.split("|");
    q(
      `select * from public.dawai_ai_begin_operation('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','${opId}'::uuid,'${resTok}'::uuid);`,
    );
    let calls = 0;
    const provider = {
      ...createFakeAiProvider(),
      async generateText(req: AiProviderRequest) {
        calls += 1;
        return createFakeAiProvider().generateText(
          req as Parameters<ReturnType<typeof createFakeAiProvider>["generateText"]>[0],
        );
      },
    };
    const { service } = makeService(
      provider as unknown as Parameters<typeof createAiInvocationService>[0]["provider"],
    );
    await expect(
      service.generateText({
        actorId,
        idempotencyKey: "int-begin-conflict-1",
        input: "hello",
        operation: {
          id: "lesson.generate",
          version: "1.0.0",
          modelPolicyId: "lesson.generate",
          mode: "text",
          maxOutputTokens: 50,
          maxOutputCharacters: 200,
          timeoutMs: 1000,
          buildMessages: () => [{ role: "user", content: "hello" }],
        },
      }),
    ).rejects.toMatchObject({ code: "operation_conflict" });
    expect(calls).toBe(0);
    expect(
      q("select state from public.ai_operations where idempotency_key='int-begin-conflict-1';"),
    ).toBe("running");
  });

  it("records uncertain outcome for potentially charged provider failure", async () => {
    const provider = {
      ...createFakeAiProvider(),
      async generateText() {
        throw new AiError("provider_unavailable", { chargeState: "uncertain" });
      },
    };
    const { service } = makeService(
      provider as unknown as Parameters<typeof createAiInvocationService>[0]["provider"],
    );
    await expect(
      service.generateText({
        actorId,
        idempotencyKey: "int-uncertain-provider-fail-1",
        input: "hello",
        operation: {
          id: "lesson.generate",
          version: "1.0.0",
          modelPolicyId: "lesson.generate",
          mode: "text",
          maxOutputTokens: 50,
          maxOutputCharacters: 200,
          timeoutMs: 1000,
          buildMessages: () => [{ role: "user", content: "hello" }],
        },
      }),
    ).rejects.toMatchObject({ code: "provider_unavailable" });
    expect(
      q(
        "select state from public.ai_operations where idempotency_key='int-uncertain-provider-fail-1';",
      ),
    ).toBe("uncertain");
  });

  it("cancels a stream without silent success when consumer stops early", async () => {
    const provider = {
      ...createFakeAiProvider(),
      streamText() {
        return {
          textStream: (async function* () {
            yield "a";
            await new Promise((r) => setTimeout(r, 20));
            yield "b";
          })(),
          completion: new Promise((resolve) =>
            setTimeout(
              () =>
                resolve({
                  metadata: {
                    providerId: "fake-provider",
                    modelId: "fake/model",
                    gatewayGenerationId: null,
                    usage: {
                      inputTokens: 1,
                      outputTokens: 1,
                      totalTokens: 2,
                      cacheReadTokens: 0,
                      cacheWriteTokens: 0,
                      reasoningTokens: 0,
                    },
                    costMicros: null,
                    latencyMs: 1,
                    finishReason: "stop" as const,
                    promptTrainingDisallowed: true,
                    zeroDataRetention: true,
                  },
                  status: "completed" as const,
                  errorCode: null,
                }),
              200,
            ),
          ),
          cancel() {},
        };
      },
    };
    const { service } = makeService(
      provider as unknown as Parameters<typeof createAiInvocationService>[0]["provider"],
    );
    const stream = await service.streamText({
      actorId,
      idempotencyKey: "int-stream-cancel-1",
      input: "hello",
      operation: {
        id: "lesson.generate",
        version: "1.0.0",
        modelPolicyId: "lesson.generate",
        mode: "stream",
        maxOutputTokens: 50,
        maxOutputCharacters: 200,
        timeoutMs: 1000,
        buildMessages: () => [{ role: "user", content: "hello" }],
      },
    });
    const iter = stream.textStream[Symbol.asyncIterator]();
    await iter.next();
    await iter.return?.();
    const completion = await stream.completion;
    expect(["cancelled", "failed"]).toContain(completion.status);
    expect(["uncertain", "cancelled", "released", "settled"]).toContain(
      q("select state from public.ai_operations where idempotency_key='int-stream-cancel-1';"),
    );
  });

  it("rejects duplicate idempotency replay after completion (no double charge)", async () => {
    const { service } = makeService();
    const req = {
      actorId,
      idempotencyKey: "int-idem-dup-1",
      input: "hello",
      operation: {
        id: "lesson.generate",
        version: "1.0.0",
        modelPolicyId: "lesson.generate",
        mode: "text" as const,
        maxOutputTokens: 50,
        maxOutputCharacters: 200,
        timeoutMs: 1000,
        buildMessages: () => [{ role: "user" as const, content: "hello" }],
      },
    };
    const a = await service.generateText(req);
    expect(a.status).toBe("completed");
    await expect(service.generateText(req)).rejects.toMatchObject({ code: "operation_conflict" });
    expect(
      Number(
        q("select count(*) from public.ai_operations where idempotency_key='int-idem-dup-1';"),
      ),
    ).toBe(1);
  });

  it("fails safely when database is unavailable before invocation (no provider call)", async () => {
    let calls = 0;
    const provider = {
      ...createFakeAiProvider(),
      async generateText(req: AiProviderRequest) {
        calls += 1;
        return createFakeAiProvider().generateText(
          req as Parameters<ReturnType<typeof createFakeAiProvider>["generateText"]>[0],
        );
      },
    };
    const broken = new FlakyTransport(new PsqlTransport(), new Set(["dawai_ai_reserve_operation"]));
    const governor = createDurableAiGovernor({ transport: broken });
    const service = createAiInvocationService({
      provider: provider as unknown as Parameters<typeof createAiInvocationService>[0]["provider"],
      governor,
      policies: createAiModelPolicyRegistry([policy]),
      fingerprintSecret,
      fingerprintKeyVersion: "v1",
      environment: "test",
    });
    await expect(
      service.generateText({
        actorId,
        idempotencyKey: "int-db-unavail-1",
        input: "hello",
        operation: {
          id: "lesson.generate",
          version: "1.0.0",
          modelPolicyId: "lesson.generate",
          mode: "text",
          maxOutputTokens: 50,
          maxOutputCharacters: 200,
          timeoutMs: 1000,
          buildMessages: () => [{ role: "user", content: "hello" }],
        },
      }),
    ).rejects.toBeTruthy();
    expect(calls).toBe(0);
  });

  it("keeps operation uncertain when settlement fails after provider execution", async () => {
    let calls = 0;
    const provider = {
      ...createFakeAiProvider(),
      async generateText(req: AiProviderRequest) {
        calls += 1;
        return createFakeAiProvider().generateText(
          req as Parameters<ReturnType<typeof createFakeAiProvider>["generateText"]>[0],
        );
      },
    };
    const flaky = new FlakyTransport(new PsqlTransport(), new Set(["dawai_ai_settle_operation"]));
    const governor = createDurableAiGovernor({ transport: flaky });
    const service = createAiInvocationService({
      provider: provider as unknown as Parameters<typeof createAiInvocationService>[0]["provider"],
      governor,
      policies: createAiModelPolicyRegistry([policy]),
      fingerprintSecret,
      fingerprintKeyVersion: "v1",
      environment: "test",
    });
    await expect(
      service.generateText({
        actorId,
        idempotencyKey: "int-settle-fail-1",
        input: "hello",
        operation: {
          id: "lesson.generate",
          version: "1.0.0",
          modelPolicyId: "lesson.generate",
          mode: "text",
          maxOutputTokens: 50,
          maxOutputCharacters: 200,
          timeoutMs: 1000,
          buildMessages: () => [{ role: "user", content: "hello" }],
        },
      }),
    ).rejects.toBeTruthy();
    expect(calls).toBe(1);
    expect(["uncertain", "running"]).toContain(
      q("select state from public.ai_operations where idempotency_key='int-settle-fail-1';"),
    );
  });
});
