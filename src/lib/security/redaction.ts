/**
 * Pure redaction helpers for application-controlled logs and error reporting.
 *
 * Never pass raw request headers, URLs, provider errors, or auth payloads to a
 * logger. These helpers are intentionally conservative: they redact common
 * credential parameter names, bearer tokens, JWTs, Supabase keys, cookies, and
 * signed-URL signatures while keeping the surrounding message useful.
 */

const SENSITIVE_PARAM_NAMES = [
  "access_token",
  "refresh_token",
  "provider_token",
  "provider_refresh_token",
  "token",
  "token_hash",
  "code",
  "code_verifier",
  "api_key",
  "apikey",
  "key",
  "secret",
  "password",
  "current_password",
  "new_password",
  "password_confirmation",
  "email",
  "phone",
  "otp",
  "signature",
  "sig",
  "x-amz-signature",
  "x-amz-credential",
  "x-amz-security-token",
  "x-goog-signature",
  "x-goog-credential",
  "authorization",
] as const;

const SENSITIVE_PARAM_PATTERN = new RegExp(
  `((?:^|[?&#;\\s"',])(?:${SENSITIVE_PARAM_NAMES.join("|")})=)([^&#;\\s"',]+)`,
  "gi",
);

const SENSITIVE_JSON_PATTERN = new RegExp(
  `("(?:${SENSITIVE_PARAM_NAMES.join("|")})"\\s*:\\s*")([^"]*)(")`,
  "gi",
);

const AUTHORIZATION_HEADER_PATTERN =
  /((?:proxy-)?authorization\s*[:=]\s*)(?:bearer\s+)?[^\s,;"'}]+/gi;

const BEARER_TOKEN_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;

const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\b/g;

const SUPABASE_KEY_PATTERN = /\bsb_(?:secret|publishable)_[A-Za-z0-9_-]+/g;

const COOKIE_HEADER_PATTERN = /((?:set-)?cookie\s*:\s*)[^\r\n]+/gi;

const URL_USERINFO_PATTERN = /(\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:)([^@/\s]+)(@)/gi;

export const REDACTED = "<redacted>";

export function redactSensitiveText(value: string): string {
  return value
    .replace(SENSITIVE_PARAM_PATTERN, `$1${REDACTED}`)
    .replace(SENSITIVE_JSON_PATTERN, `$1${REDACTED}$3`)
    .replace(AUTHORIZATION_HEADER_PATTERN, `$1${REDACTED}`)
    .replace(BEARER_TOKEN_PATTERN, `Bearer ${REDACTED}`)
    .replace(JWT_PATTERN, REDACTED)
    .replace(SUPABASE_KEY_PATTERN, REDACTED)
    .replace(COOKIE_HEADER_PATTERN, `$1${REDACTED}`)
    .replace(URL_USERINFO_PATTERN, `$1${REDACTED}$3`);
}

/**
 * Redact a URL before logging it. Falls back to text redaction when the value
 * is not a valid absolute URL.
 */
export function redactUrl(value: string | URL): string {
  const raw = value instanceof URL ? value.toString() : value;

  try {
    return redactSensitiveText(new URL(raw).toString());
  } catch {
    return redactSensitiveText(raw);
  }
}

export type SafeErrorDetails = {
  name: string;
  message: string;
  code?: string;
  digest?: string;
  stack?: string;
};

/**
 * Produce a log-safe error summary. Headers, request bodies, query strings, and
 * provider payloads are never copied into the result.
 */
export function safeErrorDetails(error: unknown): SafeErrorDetails {
  if (error instanceof Error) {
    const details: SafeErrorDetails = {
      name: error.name,
      message: redactSensitiveText(error.message),
    };

    if ("code" in error && typeof error.code === "string") {
      details.code = redactSensitiveText(error.code);
    }

    if ("digest" in error && typeof error.digest === "string") {
      details.digest = redactSensitiveText(error.digest);
    }

    if (error.stack) {
      details.stack = redactSensitiveText(error.stack);
    }

    return details;
  }

  return {
    name: "UnknownError",
    message: redactSensitiveText(String(error)),
  };
}
