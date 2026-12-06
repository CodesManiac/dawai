import "server-only";

import { AiError } from "@/server/ai/errors";
import {
  AI_CONFIG_ENV,
  assertLiveExecutionAuthorized,
  readAiLiveConfig,
  type AiEnvironment,
} from "@/server/ai/config";
import { createFakeAiProvider } from "@/server/ai/providers/fake";
import { createGatewayAiProvider } from "@/server/ai/providers/gateway";
import type { AiProvider } from "@/server/ai/provider";

export interface CreateAiProviderFromEnvOptions {
  env?: AiEnvironment;
  nodeEnv?: string;
}

/**
 * Create a provider from explicit server configuration.
 *
 * There is no default provider. Production never selects fake mode. Live mode
 * is gated but still not a Phase D authorization; the invocation service also
 * requires a durable governor and explicit live enablement.
 */
export function createAiProviderFromEnv(options: CreateAiProviderFromEnvOptions = {}): AiProvider {
  const env = options.env ?? process.env;
  const nodeEnv = options.nodeEnv ?? env.NODE_ENV ?? "development";
  const provider = env[AI_CONFIG_ENV.provider]?.trim();

  if (!provider) {
    throw new AiError("provider_not_configured");
  }

  if (provider === "fake") {
    if (nodeEnv === "production" || env[AI_CONFIG_ENV.allowFakeProvider] !== "true") {
      throw new AiError("fake_provider_forbidden");
    }

    return createFakeAiProvider();
  }

  if (provider === "gateway") {
    const config = readAiLiveConfig(env);
    assertLiveExecutionAuthorized(config);
    return createGatewayAiProvider({ apiKey: config.gatewayApiKey! });
  }

  throw new AiError("invalid_configuration");
}
