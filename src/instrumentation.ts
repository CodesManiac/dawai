import type { Instrumentation } from "next";

import { redactUrl, safeErrorDetails } from "@/lib/security/redaction";

/**
 * Safe server-error logging.
 *
 * Next passes request headers and a path that may include query parameters to
 * `onRequestError`. Never forward either wholesale: headers can contain auth
 * cookies, and query strings can contain PKCE codes or signed-URL signatures.
 * Only a redacted path and the error summary are logged.
 */
export const onRequestError: Instrumentation.onRequestError = (error, request, context) => {
  const details = safeErrorDetails(error);

  console.error(
    JSON.stringify({
      event: "request_error",
      name: details.name,
      message: details.message,
      ...(details.code ? { code: details.code } : {}),
      ...(details.digest ? { digest: details.digest } : {}),
      path: redactUrl(request.path),
      method: request.method,
      routePath: context.routePath,
      routeType: context.routeType,
    }),
  );
};
