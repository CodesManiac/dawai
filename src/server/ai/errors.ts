/**
 * Stable, non-content-bearing errors for the AI server boundary.
 *
 * Raw provider/SDK messages can contain prompts, source text, headers, URLs, or
 * credentials. They are deliberately discarded. Callers receive a stable code
 * and a generic message that is safe for logs and UI mapping.
 */
export const AI_ERROR_CODES = [
  "ai_disabled",
  "invalid_configuration",
  "live_execution_disabled",
  "live_execution_not_authorized",
  "fake_provider_forbidden",
  "provider_not_configured",
  "invalid_actor",
  "invalid_operation",
  "invalid_request",
  "invalid_policy",
  "unsupported_output_mode",
  "input_too_large",
  "output_too_large",
  "invalid_output",
  "missing_usage",
  "invalid_usage",
  "governance_required",
  "governance_unavailable",
  "reservation_rejected",
  "budget_exceeded",
  "operation_conflict",
  "execution_fence_conflict",
  "provider_authentication",
  "provider_forbidden",
  "provider_rate_limited",
  "provider_invalid_request",
  "provider_not_found",
  "provider_unavailable",
  "provider_timeout",
  "cancelled",
  "provider_stream_error",
  "provider_content_filtered",
  "privacy_unverified",
  "provider_identity_mismatch",
  "settlement_failed",
  "unknown",
] as const;

export type AiErrorCode = (typeof AI_ERROR_CODES)[number];

export type AiChargeState = "not_started" | "not_charged" | "uncertain" | "charged";

const MESSAGES: Record<AiErrorCode, string> = {
  ai_disabled: "AI is not available right now.",
  invalid_configuration: "The AI service is not configured correctly.",
  live_execution_disabled: "Live AI execution is disabled.",
  live_execution_not_authorized: "Live AI execution has not been authorized.",
  fake_provider_forbidden: "The fake AI provider is not available in this environment.",
  provider_not_configured: "No AI provider is configured.",
  invalid_actor: "The AI request did not include a valid account.",
  invalid_operation: "The AI operation is not valid.",
  invalid_request: "The AI request is not valid.",
  invalid_policy: "The AI model policy is not valid.",
  unsupported_output_mode: "This AI output mode is not supported.",
  input_too_large: "This source is too long for the AI operation.",
  output_too_large: "The AI response exceeded its allowed size.",
  invalid_output: "The AI response did not match the expected format.",
  missing_usage: "The AI provider did not report usage.",
  invalid_usage: "The AI provider reported invalid usage.",
  governance_required: "AI usage governance is required.",
  governance_unavailable: "AI usage governance is unavailable.",
  reservation_rejected: "The AI request could not be reserved.",
  budget_exceeded: "The AI usage limit has been reached.",
  operation_conflict: "This AI operation is already in progress or finished.",
  execution_fence_conflict: "This AI execution is no longer valid.",
  provider_authentication: "The AI provider rejected its credentials.",
  provider_forbidden: "The AI provider rejected the request.",
  provider_rate_limited: "The AI provider is busy. Try again later.",
  provider_invalid_request: "The AI request was rejected.",
  provider_not_found: "The AI model is not available.",
  provider_unavailable: "The AI provider is unavailable.",
  provider_timeout: "The AI request timed out.",
  cancelled: "The AI request was cancelled.",
  provider_stream_error: "The AI response was interrupted.",
  provider_content_filtered: "The AI provider could not produce a response for this request.",
  privacy_unverified: "The AI request could not be verified as private.",
  provider_identity_mismatch: "The AI provider did not match the approved route.",
  settlement_failed: "The AI usage record could not be finalized.",
  unknown: "The AI request could not be completed.",
};

export class AiError extends Error {
  readonly code: AiErrorCode;
  readonly chargeState: AiChargeState;

  constructor(code: AiErrorCode, options?: { message?: string; chargeState?: AiChargeState }) {
    super(options?.message ?? MESSAGES[code]);
    this.name = "AiError";
    this.code = code;
    this.chargeState = options?.chargeState ?? "not_started";
  }
}

export function aiErrorMessage(code: AiErrorCode): string {
  return MESSAGES[code];
}

export function isAiError(error: unknown): error is AiError {
  return error instanceof AiError;
}

export function toAiError(error: unknown, fallback: AiErrorCode = "unknown"): AiError {
  if (error instanceof AiError) {
    return error;
  }

  return new AiError(fallback);
}
