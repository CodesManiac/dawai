import "server-only";

import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { request as httpsRequest } from "node:https";
import type { LookupFunction } from "node:net";

import { IngestionOperationError } from "@/server/documents/ingestion/errors";
import { MAX_FILE_BYTES } from "@/server/documents/parsers";
import {
  resolvePublicHost,
  validatePublicHttpUrl,
  type HostLookup,
  type ResolvedPublicAddress,
} from "@/server/documents/ingestion/public-address";

export const PUBLIC_HTML_TIMEOUT_MS = 15_000;
export const PUBLIC_HTML_MAX_REDIRECTS = 5;
export const PUBLIC_HTML_MAX_BYTES = MAX_FILE_BYTES;

const HTML_CONTENT_TYPES = ["text/html", "application/xhtml+xml"] as const;

export type PublicHttpResponse = {
  statusCode: number;
  headers: IncomingHttpHeaders;
  body: Uint8Array;
};

export type PublicRequester = (input: {
  url: URL;
  address: ResolvedPublicAddress;
  signal: AbortSignal;
  maxBytes: number;
}) => Promise<PublicHttpResponse>;

export type FetchPublicHtmlOptions = {
  signal?: AbortSignal;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  resolveHost?: HostLookup;
  request?: PublicRequester;
};

export type FetchedPublicHtml = {
  bytes: Uint8Array;
  contentType: string;
  charset: string | null;
  finalUrl: string;
};

function firstHeader(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function normalizeContentType(value: string | undefined): {
  mediaType: string;
  charset: string | null;
} {
  if (!value) {
    return { mediaType: "", charset: null };
  }

  const [mediaTypeRaw, ...parameters] = value.split(";");
  const mediaType = mediaTypeRaw?.trim().toLowerCase() ?? "";
  let charset: string | null = null;

  for (const parameter of parameters) {
    const match = /^\s*charset\s*=\s*("([^"]+)"|'([^']+)'|([^;\s]+))\s*$/i.exec(parameter);
    if (match) {
      charset = (match[2] ?? match[3] ?? match[4] ?? "").trim().toLowerCase() || null;
      break;
    }
  }

  return { mediaType, charset };
}

function pinnedLookup(address: ResolvedPublicAddress): LookupFunction {
  return (_hostname, options, callback) => {
    if (options.all) {
      callback(null, [{ address: address.address, family: address.family }]);
      return;
    }

    callback(null, address.address, address.family);
  };
}

const defaultRequester: PublicRequester = async ({ url, address, signal, maxBytes }) => {
  const transport = url.protocol === "https:" ? httpsRequest : httpRequest;
  const hostname = url.hostname.replace(/^\[|\]$/g, "");

  return new Promise<PublicHttpResponse>((resolve, reject) => {
    const request = transport(
      {
        protocol: url.protocol,
        hostname,
        port: url.port || (url.protocol === "https:" ? "443" : "80"),
        path: `${url.pathname}${url.search}`,
        method: "GET",
        headers: {
          accept: "text/html,application/xhtml+xml;q=0.9",
          "accept-encoding": "identity",
          "user-agent": "Dawai/0.1 public-html-fetcher",
        },
        agent: false,
        lookup: pinnedLookup(address),
        signal,
        ...(url.protocol === "https:" ? { servername: hostname } : {}),
      },
      (response) => {
        const contentLength = Number(firstHeader(response.headers["content-length"]));

        if (Number.isFinite(contentLength) && contentLength > maxBytes) {
          response.destroy();
          reject(new IngestionOperationError("fetch_too_large"));
          return;
        }

        const chunks: Buffer[] = [];
        let total = 0;

        response.on("data", (chunk: Buffer) => {
          total += chunk.byteLength;

          if (total > maxBytes) {
            response.destroy();
            reject(new IngestionOperationError("fetch_too_large"));
            return;
          }

          chunks.push(chunk);
        });

        response.on("end", () => {
          resolve({
            statusCode: response.statusCode ?? 0,
            headers: response.headers,
            body: new Uint8Array(Buffer.concat(chunks)),
          });
        });

        response.on("error", (error) => {
          reject(
            new IngestionOperationError(
              signal.aborted ? "fetch_timeout" : "fetch_unavailable",
              undefined,
              { cause: error },
            ),
          );
        });
      },
    );

    request.on("error", (error) => {
      reject(
        new IngestionOperationError(
          signal.aborted ? "fetch_timeout" : "fetch_unavailable",
          undefined,
          { cause: error },
        ),
      );
    });

    request.end();
  });
};

function isRedirect(statusCode: number): boolean {
  return (
    statusCode === 301 ||
    statusCode === 302 ||
    statusCode === 303 ||
    statusCode === 307 ||
    statusCode === 308
  );
}

function validateRedirect(target: URL, current: URL): URL {
  try {
    const validated = validatePublicHttpUrl(target);

    if (current.protocol === "https:" && validated.protocol === "http:") {
      throw new Error("HTTPS redirects may not downgrade to HTTP.");
    }

    return validated;
  } catch {
    throw new IngestionOperationError("fetch_unsafe_redirect");
  }
}

/**
 * Fetch a public, static HTML page without JavaScript execution.
 *
 * Every hop validates the scheme, port, credentials, and DNS answers. The
 * connection is pinned to the validated address so a second DNS lookup cannot
 * redirect the socket to a private network.
 */
export async function fetchPublicHtml(
  input: string | URL,
  options: FetchPublicHtmlOptions = {},
): Promise<FetchedPublicHtml> {
  const maxBytes = options.maxBytes ?? PUBLIC_HTML_MAX_BYTES;
  const maxRedirects = options.maxRedirects ?? PUBLIC_HTML_MAX_REDIRECTS;
  const timeoutMs = options.timeoutMs ?? PUBLIC_HTML_TIMEOUT_MS;
  const resolveHost = options.resolveHost ?? resolvePublicHost;
  const request = options.request ?? defaultRequester;

  if (maxBytes < 1 || maxBytes > MAX_FILE_BYTES) {
    throw new IngestionOperationError("fetch_too_large");
  }

  if (maxRedirects < 0 || maxRedirects > 10 || timeoutMs < 1) {
    throw new IngestionOperationError("fetch_invalid_url");
  }

  const controller = new AbortController();
  const abortFromCaller = () => controller.abort();

  if (options.signal?.aborted) {
    controller.abort();
  }

  options.signal?.addEventListener("abort", abortFromCaller, { once: true });
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let current = validatePublicHttpUrl(input);

  try {
    for (let redirectCount = 0; redirectCount <= maxRedirects; redirectCount += 1) {
      if (controller.signal.aborted) {
        throw new IngestionOperationError(
          options.signal?.aborted ? "fetch_unavailable" : "fetch_timeout",
        );
      }

      const addresses = await resolveHost(current.hostname);

      if (addresses.length === 0) {
        throw new IngestionOperationError("fetch_private_address");
      }

      const response = await request({
        url: current,
        address: addresses[0]!,
        signal: controller.signal,
        maxBytes,
      });

      if (isRedirect(response.statusCode)) {
        const location = firstHeader(response.headers.location);

        if (!location || redirectCount === maxRedirects) {
          throw new IngestionOperationError("fetch_unsafe_redirect");
        }

        let target: URL;
        try {
          target = new URL(location, current);
        } catch {
          throw new IngestionOperationError("fetch_unsafe_redirect");
        }

        current = validateRedirect(target, current);
        continue;
      }

      if (response.statusCode !== 200) {
        throw new IngestionOperationError("fetch_http_error");
      }

      const contentTypeHeader = firstHeader(response.headers["content-type"]);
      const { mediaType, charset } = normalizeContentType(contentTypeHeader);

      if (!(HTML_CONTENT_TYPES as readonly string[]).includes(mediaType)) {
        throw new IngestionOperationError("fetch_unsupported_content_type");
      }

      const contentEncoding = firstHeader(response.headers["content-encoding"])
        ?.trim()
        .toLowerCase();

      if (contentEncoding && contentEncoding !== "identity") {
        throw new IngestionOperationError("fetch_unsupported_content_type");
      }

      if (response.body.byteLength > maxBytes) {
        throw new IngestionOperationError("fetch_too_large");
      }

      if (response.body.byteLength === 0) {
        throw new IngestionOperationError("fetch_http_error");
      }

      return {
        bytes: response.body,
        contentType: mediaType,
        charset,
        finalUrl: current.toString(),
      };
    }

    throw new IngestionOperationError("fetch_unsafe_redirect");
  } catch (error) {
    if (error instanceof IngestionOperationError) {
      if (controller.signal.aborted) {
        if (options.signal?.aborted) {
          throw new IngestionOperationError("fetch_unavailable", undefined, { cause: error });
        }

        throw new IngestionOperationError("fetch_timeout", undefined, { cause: error });
      }

      throw error;
    }

    throw new IngestionOperationError(
      controller.signal.aborted && !options.signal?.aborted ? "fetch_timeout" : "fetch_unavailable",
      undefined,
      { cause: error },
    );
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", abortFromCaller);
  }
}
