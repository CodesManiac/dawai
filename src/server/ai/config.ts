import "server-only";

import { AiError } from "@/server/ai/errors";

/**
 * Server-only live-AI configuration gates.
 *
 * Phase B has no production wiring. These functions fail closed and exist so a
 * later phase cannot enable live traffic by setting only a quota value or a
 * model name. Do not log the values of these environment variables.
 */
export const AI_CONFIG_ENV = {
  liveExecutionEnabled: "AI_LIVE_EXECUTION_ENABLED",
  paidSpendCeilingMicros: "AI_PAID_SPEND_CEILING_MICROS",
  freeCreditEvaluationApproved: "AI_FREE_CREDIT_EVALUATION_APPROVED",
  freeCreditPrivacyVerified: "AI_FREE_CREDIT_PRIVACY_VERIFIED",
  freeCreditChargeProtectionVerified: "AI_FREE_CREDIT_CHARGE_PROTECTION_VERIFIED",
  gatewayApiKey: "AI_GATEWAY_API_KEY",
  fingerprintSecret: "AI_FINGERPRINT_SECRET",
  fingerprintKeyVersion: "AI_FINGERPRINT_KEY_VERSION",
  provider: "AI_PROVIDER",
  allowFakeProvider: "AI_ALLOW_FAKE_PROVIDER",
} as const;

export type AiEnvironment = Readonly<Record<string, string | undefined>>;

export interface AiLiveConfig {
  liveExecutionEnabled: boolean;
  paidSpendCeilingMicros: number;
  freeCreditEvaluationApproved: boolean;
  freeCreditPrivacyVerified: boolean;
  freeCreditChargeProtectionVerified: boolean;
  gatewayApiKey: string | null;
}

function readBoolean(env: AiEnvironment, name: string, fallback = false): boolean {
  const raw = env[name]?.trim().toLowerCase();

  if (raw === undefined || raw === "") {
    return fallback;
  }

  if (raw === "true") {
    return true;
  }

  if (raw === "false") {
    return false;
  }

  throw new AiError("invalid_configuration");
}

function readNonNegativeInteger(env: AiEnvironment, name: string, fallback: number): number {
  const raw = env[name]?.trim();

  if (raw === undefined || raw === "") {
    return fallback;
  }

  if (!/^\d+$/.test(raw)) {
    throw new AiError("invalid_configuration");
  }

  const value = Number(raw);

  if (!Number.isSafeInteger(value) || value < 0) {
    throw new AiError("invalid_configuration");
  }

  return value;
}

export function readAiLiveConfig(env: AiEnvironment = process.env): AiLiveConfig {
  return {
    liveExecutionEnabled: readBoolean(env, AI_CONFIG_ENV.liveExecutionEnabled),
    paidSpendCeilingMicros: readNonNegativeInteger(env, AI_CONFIG_ENV.paidSpendCeilingMicros, 0),
    freeCreditEvaluationApproved: readBoolean(env, AI_CONFIG_ENV.freeCreditEvaluationApproved),
    freeCreditPrivacyVerified: readBoolean(env, AI_CONFIG_ENV.freeCreditPrivacyVerified),
    freeCreditChargeProtectionVerified: readBoolean(
      env,
      AI_CONFIG_ENV.freeCreditChargeProtectionVerified,
    ),
    gatewayApiKey: env[AI_CONFIG_ENV.gatewayApiKey]?.trim() || null,
  };
}

/**
 * Authorize a live provider request.
 *
 * The approved initial paid ceiling is exactly zero. Live execution therefore
 * remains impossible unless every separately verified free-credit condition is
 * true and a Gateway key is configured. Phase C and Phase D still have to
 * authorize production execution; this gate is not that authorization.
 */
export function assertLiveExecutionAuthorized(config: AiLiveConfig): void {
  if (!config.liveExecutionEnabled) {
    throw new AiError("live_execution_disabled");
  }

  if (config.paidSpendCeilingMicros !== 0) {
    throw new AiError("live_execution_not_authorized");
  }

  if (
    !config.freeCreditEvaluationApproved ||
    !config.freeCreditPrivacyVerified ||
    !config.freeCreditChargeProtectionVerified
  ) {
    throw new AiError("live_execution_not_authorized");
  }

  if (!config.gatewayApiKey) {
    throw new AiError("invalid_configuration");
  }
}

export function getAiFingerprintSecret(env: AiEnvironment = process.env): string {
  const secret = env[AI_CONFIG_ENV.fingerprintSecret]?.trim() ?? "";

  if (secret.length < 32) {
    throw new AiError("invalid_configuration");
  }

  return secret;
}

export function getAiFingerprintKeyVersion(env: AiEnvironment = process.env): string {
  const version = env[AI_CONFIG_ENV.fingerprintKeyVersion]?.trim() || "v1";

  if (!/^[a-zA-Z0-9._-]{1,32}$/.test(version)) {
    throw new AiError("invalid_configuration");
  }

  return version;
}
