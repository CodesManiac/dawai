import "server-only";

import { createClient } from "@supabase/supabase-js";

import {
  getServiceRoleConfig,
  type ServiceRoleRpcError,
  type ServiceRoleRpcResponse,
} from "@/server/supabase/service-role";

/**
 * Server-only, allow-listed transport for AI governance RPCs.
 *
 * The privileged Supabase client stays inside this closure. The AI feature
 * boundary never receives a client, a service-role key, an execution token, or
 * a generation identifier in a browser-safe form.
 */
export const AI_GOVERNANCE_RPC_NAMES = [
  "dawai_ai_reserve_operation",
  "dawai_ai_begin_operation",
  "dawai_ai_settle_operation",
  "dawai_ai_release_operation",
  "dawai_ai_mark_uncertain",
  "dawai_ai_reconcile_operation",
  "dawai_ai_expire_stale_operations",
] as const;

export type AiGovernanceRpcName = (typeof AI_GOVERNANCE_RPC_NAMES)[number];

export interface AiGovernanceServiceRoleTransport {
  rpc(name: AiGovernanceRpcName, args: Record<string, unknown>): Promise<ServiceRoleRpcResponse>;
}

export function createAiGovernanceServiceRoleTransport(): AiGovernanceServiceRoleTransport {
  const { url, serviceRoleKey } = getServiceRoleConfig();
  const client = createClient(url, serviceRoleKey, {
    auth: {
      autoRefreshToken: false,
      detectSessionInUrl: false,
      persistSession: false,
    },
    global: {
      headers: {
        "X-Client-Info": "dawai-ai-governance-rpc",
      },
    },
  });

  return {
    async rpc(name, args) {
      if (!AI_GOVERNANCE_RPC_NAMES.includes(name)) {
        throw new Error("Unsupported AI governance RPC.");
      }

      const { data, error } = await client.rpc(name, args);

      return {
        data,
        error: error
          ? {
              code: error.code,
              message: error.message,
            }
          : null,
      };
    },
  };
}

export type { ServiceRoleRpcError, ServiceRoleRpcResponse };
